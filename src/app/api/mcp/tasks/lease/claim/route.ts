import { z } from 'zod'
import { readJsonBody } from '@/lib/mcp/readJsonBody'
import { requireAgentWriteRole } from '@/lib/mcp/agents/readRoleGuard'
import { wrapMcpRoute, checkMcpRouteRateLimit as checkMcpRateLimit, validateMcpRouteAuth as validateMcpAuth } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server';

import prisma from '@/lib/prisma';
import { getProjectWhere } from '@/utils/controllers/projects/getAllIncludes';
import { findTaskByIdentifier, taskIdentifierErrorResponse } from '@/lib/mcp/tasks/resolveTask';
import {
  canManageLease,
  clampLeaseTtlSeconds,
  isValidLeaseToken,
} from '@/lib/mcp/tasks/lease';
import { lockAgentMutationFence, lockTaskTeamScope, TaskTeamScopeError } from '@/lib/mcp/tasks/agentMutationFence';

const bodySchema = z.object({
  task_id: z.number({ error: 'task_id must be a positive integer' }).int({ error: 'task_id must be a positive integer' }).positive({ error: 'task_id must be a positive integer' }).max(2147483647, { error: 'task_id must be a positive integer' }),
  ttl_seconds: z.number({ error: 'ttl_seconds must be a finite number' }).optional(),
  lease_token: z.custom<string>(isValidLeaseToken, { error: 'lease_token must be a UUID' }).optional(),
  require_assignment: z.boolean({ error: 'assignment preconditions must be booleans' }).optional(),
  require_unassigned: z.boolean({ error: 'assignment preconditions must be booleans' }).optional(),
  require_no_agent_assignment: z.boolean({ error: 'assignment preconditions must be booleans' }).optional(),
});

type LeaseRow = {
  taskId: number;
  holder: number;
  agentId: string | null;
  token: string | null;
  expiresAt: Date;
  heartbeatAt: Date;
};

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

  const body = await readJsonBody<unknown>(request, {
    invalidJson: () => NextResponse.json({ success: false, error: 'Request body must be valid JSON' }, { status: 400 }),
    invalidObject: () => NextResponse.json({ success: false, error: 'Request body must be a JSON object' }, { status: 400 }),
  });
  if (!body.ok) return body.response;
  const parsed = bodySchema.safeParse(body.body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return NextResponse.json({ success: false, ...(issue?.path[0] === 'task_id' ? { code: 'invalid_field' } : {}), error: issue?.message ?? 'Invalid request body' }, { status: 400 });
  }
  const { task_id, ttl_seconds, lease_token, require_assignment, require_unassigned, require_no_agent_assignment } = parsed.data;
  if (
    [require_assignment, require_unassigned, require_no_agent_assignment].filter(Boolean)
      .length > 1
  ) {
    return NextResponse.json(
      { success: false, error: 'assignment preconditions are mutually exclusive' },
      { status: 400 }
    );
  }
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

    const ttlSeconds = clampLeaseTtlSeconds(ttl_seconds as number | undefined);
    const leaseToken = lease_token ?? null;

    const leases = await prisma.$transaction(async (tx) => {
      await lockAgentMutationFence(tx, task.id);
      await lockTaskTeamScope(tx, task.id, ctx.user.id, ctx.agentId, ctx.teamScope);

      const liveTask = await tx.task.findUnique({
        where: { id: task.id },
        select: { status: true },
      });
      if (!liveTask || liveTask.status === 'Deleted') return [];

      if (require_assignment) {
        const assignments = await tx.assignees.findMany({
          where: { taskId: task.id, agentId: { not: null } },
          select: { agentId: true },
        });
        if (
          !assignments.some(({ agentId }) => agentId === ctx.agentId) ||
          assignments.some(({ agentId }) => agentId !== ctx.agentId)
        ) return [];
      }
      if (require_unassigned) {
        const assignment = await tx.assignees.findFirst({
          where: { taskId: task.id },
          select: { id: true },
        });
        if (assignment) return [];
      }
      if (require_no_agent_assignment) {
        const agentAssignment = await tx.assignees.findFirst({
          where: { taskId: task.id, agentId: { not: null } },
          select: { id: true },
        });
        if (agentAssignment) return [];
      }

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
          "expiresAt" = EXCLUDED."expiresAt",
          "heartbeatAt" = EXCLUDED."heartbeatAt"
        WHERE "TaskLease"."expiresAt" <= now()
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
      const conflictingLeases = await prisma.$queryRaw<Array<{ holder: number; agentId: string | null }>>`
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
