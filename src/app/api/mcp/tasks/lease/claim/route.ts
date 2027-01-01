import { requireAgentWriteRole } from '@/lib/mcp/agents/readRoleGuard'
import { wrapMcpRoute, checkMcpRouteRateLimit as checkMcpRateLimit, validateMcpRouteAuth as validateMcpAuth } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { refuseUnknownFields } from '@/lib/mcp/registry/task-write-body';
import prisma from '@/lib/prisma';
import { getProjectWhere } from '@/utils/controllers/projects/getAllIncludes';
import { findTaskByIdentifier, taskIdentifierErrorResponse } from '@/lib/mcp/tasks/resolveTask';
import {
  canManageLease,
  clampLeaseTtlSeconds,
  isValidLeaseToken,
  isValidTaskId,
} from '@/lib/mcp/tasks/lease';
import { lockAgentMutationFence, lockTaskTeamScope, TaskTeamScopeError } from '@/lib/mcp/tasks/agentMutationFence';
import type { AgentId, TaskId, UserId } from '@/lib/ids';

type LeaseRow = {
  taskId: TaskId;
  holder: number;
  agentId: AgentId | null;
  token: string | null;
  expiresAt: Date;
  heartbeatAt: Date;
};

const ASSIGNMENT_BOOLEAN_ERROR = 'assignment preconditions must be booleans';

const leaseClaimBodySchema = z
  .object(
    {
      task_id: z.custom<number>(isValidTaskId, 'task_id must be a positive integer'),
      ttl_seconds: z.number('ttl_seconds must be a finite number').optional(),
      lease_token: z.custom<string>(isValidLeaseToken, 'lease_token must be a UUID').optional(),
      require_assignment: z.boolean(ASSIGNMENT_BOOLEAN_ERROR).optional(),
      require_unassigned: z.boolean(ASSIGNMENT_BOOLEAN_ERROR).optional(),
      require_no_agent_assignment: z.boolean(ASSIGNMENT_BOOLEAN_ERROR).optional(),
    },
    'Request body must be a JSON object'
  )
  .refine(
    ({ require_assignment, require_unassigned, require_no_agent_assignment }) =>
      [require_assignment, require_unassigned, require_no_agent_assignment].filter(Boolean)
        .length <= 1,
    'assignment preconditions are mutually exclusive'
  );

export async function POST(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const rateLimited = await checkMcpRateLimit(request);
  if (rateLimited) return rateLimited;
  const ctx = await validateMcpAuth(request);
  if (!ctx) {
    return NextResponse.json(
      {
        success: false,
        error: 'Unauthorized. Invalid or missing authentication token.',
      },
      { status: 401 }
    );
  }
  const roleRefusal = await requireAgentWriteRole(ctx);
  if (roleRefusal) return roleRefusal;
  if (!ctx.agentId) {
    return NextResponse.json(
      { success: false, error: 'Task mutation leases require an agent token' },
      { status: 403 }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { success: false, error: 'Request body must be valid JSON' },
      { status: 400 }
    );
  }

  const unknownField = refuseUnknownFields(body, Object.keys(leaseClaimBodySchema.shape));
  if (unknownField) return unknownField;

  const parsed = leaseClaimBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: parsed.error.issues[0].message },
      { status: 400 }
    );
  }

  const {
    task_id,
    ttl_seconds,
    lease_token,
    require_assignment,
    require_unassigned,
    require_no_agent_assignment,
  } = parsed.data;
  try {
    const task = await findTaskByIdentifier(
      ctx.user,
      { task_id },
      ctx.agentId, undefined, ctx.teamScope
    );
    if (!task) {
      return NextResponse.json(
        { success: false, error: 'Task not found or access denied' },
        { status: 404 }
      );
    }

    const ttlSeconds = clampLeaseTtlSeconds(ttl_seconds);
    const leaseToken = lease_token ?? null;

    const leases = await prisma.$transaction(async (tx) => {
      await lockAgentMutationFence(tx, task.id as TaskId);
      await lockTaskTeamScope(tx, task.id as TaskId, ctx.user.id as UserId, ctx.agentId as AgentId | null, ctx.teamScope);

      const [liveTaskResult, preconditionMetResult] = await Promise.allSettled([
        (async () => tx.task.findUnique({
          where: { id: task.id },
          select: { status: true },
        }))(),
        (async () => {
          if (require_assignment) {
            const assignments = await tx.assignees.findMany({
              where: { taskId: task.id, agentId: { not: null } },
              select: { agentId: true },
            });
            return assignments.some(({ agentId }) => agentId === ctx.agentId) &&
              !assignments.some(({ agentId }) => agentId !== ctx.agentId);
          }
          if (require_unassigned) {
            return !(await tx.assignees.findFirst({
              where: { taskId: task.id },
              select: { id: true },
            }));
          }
          if (require_no_agent_assignment) {
            return !(await tx.assignees.findFirst({
              where: { taskId: task.id, agentId: { not: null } },
              select: { id: true },
            }));
          }
          return true;
        })(),
      ]);
      if (liveTaskResult.status === 'rejected') throw liveTaskResult.reason;
      const liveTask = liveTaskResult.value;
      if (!liveTask || liveTask.status === 'Deleted') return [];
      if (preconditionMetResult.status === 'rejected') throw preconditionMetResult.reason;
      if (!preconditionMetResult.value) return [];

      return tx.$queryRaw<LeaseRow[]>`
        INSERT INTO "TaskLease" ("taskId", "holder", "agentId", "token", "expiresAt", "heartbeatAt")
        VALUES (${task.id}, ${ctx.user.id}, ${ctx.agentId}, ${leaseToken}, now() + (${ttlSeconds} * INTERVAL '1 second'), now())
        ON CONFLICT ("taskId") DO UPDATE SET
          "holder" = EXCLUDED."holder",
          "agentId" = EXCLUDED."agentId",
          -- An explicit claim never inherits adopted-lease ownership state.
          "token" = EXCLUDED."token",
          "adoptionCount" = 0,
          "adoptionRefs" = ARRAY[]::TEXT[],
          "expiresAt" = GREATEST("TaskLease"."expiresAt", EXCLUDED."expiresAt"),
          "heartbeatAt" = EXCLUDED."heartbeatAt"
        WHERE "TaskLease"."expiresAt" <= now()
          OR (
            "TaskLease"."holder" = EXCLUDED."holder"
            AND "TaskLease"."agentId" = EXCLUDED."agentId"
            AND "TaskLease"."token" IS NOT NULL
            AND "TaskLease"."token" = EXCLUDED."token"
            AND "TaskLease"."adoptionCount" = 0
          )
        RETURNING "taskId", "holder", "agentId", "token", "expiresAt", "heartbeatAt"
      `;
    });

    if (leases.length === 0) {
      const liveTask = await prisma.task.findFirst({
        where: { id: task.id, ...(ctx.teamScope != null ? { project: getProjectWhere(ctx.user.id, ctx.agentId, ctx.teamScope) } : {}) },
        select: { status: true },
      });
      if (!liveTask || liveTask.status === 'Deleted') {
        return NextResponse.json(
          {
            success: false,
            error: 'Task lifecycle precondition failed',
            message: 'Deleted tasks cannot acquire an agent mutation lease.',
          },
          { status: 409 }
        );
      }
      if (require_assignment || require_unassigned || require_no_agent_assignment) {
        const assignments = await prisma.assignees.findMany({
          where: {
            taskId: task.id,
            ...(require_unassigned ? {} : { agentId: { not: null } }),
          },
          select: { agentId: true },
        });
        const preconditionFailed = require_assignment
          ? !assignments.some(({ agentId }) => agentId === ctx.agentId) ||
            assignments.some(({ agentId }) => agentId !== ctx.agentId)
          : assignments.length > 0;
        if (preconditionFailed) {
          return NextResponse.json(
            {
              success: false,
              error: 'Assignment precondition failed',
              message: require_assignment
                ? 'The calling agent is no longer the task\'s exclusive agent assignee.'
                : require_unassigned
                  ? 'The task already has an assignee.'
                  : 'Another agent already owns the task.',
            },
            { status: 409 }
          );
        }
      }
      const conflictingLeases = await prisma.$queryRaw<Array<{ holder: number; agentId: AgentId | null }>>`
        SELECT "holder", "agentId"
        FROM "TaskLease"
        WHERE "taskId" = ${task.id} AND "expiresAt" > now()
      `;
      const conflictingLease = conflictingLeases[0];

      return NextResponse.json(
        {
          success: false,
          error: 'Lease conflict',
          message: 'Task already has an active lease.',
          lease: {
            held: true,
            holder: conflictingLease && canManageLease(
              conflictingLease.holder,
              conflictingLease.agentId,
              ctx.user.id,
              ctx.agentId
            ) ? 'current_user' : 'another_user',
            agentId: conflictingLease?.agentId ?? null,
          },
        },
        { status: 409 }
      );
    }

    const lease = leases[0];
    return NextResponse.json(
      {
        success: true,
        lease: {
          taskId: lease.taskId,
          holder: lease.holder,
          agentId: lease.agentId,
          leaseToken: lease.token,
          expiresAt: lease.expiresAt,
        },
      },
      { status: 200 }
    );
  } catch (error) {
    if (error instanceof TaskTeamScopeError) return NextResponse.json({ success: false, error: error.message }, { status: 404 })
    const identifierResponse = taskIdentifierErrorResponse(error);
    if (identifierResponse) return identifierResponse;
    console.error('[MCP Task Lease Claim] Error:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to claim task lease' },
      { status: 500 }
    );
  }

  })(request)
}
