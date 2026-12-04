import { z } from 'zod'
import { readJsonBody } from '@/lib/mcp/readJsonBody'
import { requireAgentWriteRole } from "@/lib/mcp/agents/readRoleGuard"
import { lockTaskTeamScope, TaskTeamScopeError } from "@/lib/mcp/tasks/agentMutationFence"
import { wrapMcpRoute, checkMcpRouteRateLimit as checkMcpRateLimit, validateMcpRouteAuth as validateMcpAuth } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from 'next/server';

import prisma from '@/lib/prisma';
import { findTaskByIdentifier, taskIdentifierErrorResponse } from '@/lib/mcp/tasks/resolveTask';
import {
  clampLeaseTtlSeconds,
  isValidLeaseToken,
} from '@/lib/mcp/tasks/lease';

const bodySchema = z.object({
  task_id: z.number({ error: 'task_id must be a positive integer' }).int({ error: 'task_id must be a positive integer' }).positive({ error: 'task_id must be a positive integer' }).max(2147483647, { error: 'task_id must be a positive integer' }),
  ttl_seconds: z.number({ error: 'ttl_seconds must be a finite number' }).optional(),
  lease_token: z.custom<string>(isValidLeaseToken, { error: 'lease_token must be a UUID' }).optional(),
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
  const { task_id, ttl_seconds, lease_token } = parsed.data;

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

    const mutate = (tx: import("@prisma/client").Prisma.TransactionClient) => tx.$queryRaw<LeaseRow[]>`
      UPDATE "TaskLease"
      SET
        "expiresAt" = now() + (${ttlSeconds} * INTERVAL '1 second'),
        "heartbeatAt" = now()
      WHERE "taskId" = ${task.id}
        AND "holder" = ${ctx.user.id}
        AND (${ctx.agentId}::text IS NULL OR "agentId" = ${ctx.agentId})
        AND (${ctx.agentId}::text IS NULL OR "token" IS NOT DISTINCT FROM ${leaseToken})
        AND "expiresAt" > now()
      RETURNING "taskId", "holder", "agentId", "token", "expiresAt", "heartbeatAt"
    `;
    const leases = ctx.teamScope != null ? await prisma.$transaction(async (tx) => {
      await lockTaskTeamScope(tx, task.id, ctx.user.id, ctx.agentId, ctx.teamScope);
      return mutate(tx);
    }) : await mutate(prisma);

    if (leases.length === 0) {
      return NextResponse.json(
        {
          success: false,
          error: 'Lease not found, expired, or held by another user',
        },
        { status: 404 }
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
    console.error('[MCP Task Lease Heartbeat] Error:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to heartbeat task lease' },
      { status: 500 }
    );
  }

  })(request)
}
