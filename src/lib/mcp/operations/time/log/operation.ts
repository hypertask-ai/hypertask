import { requireAgentWriteRole } from '@/lib/mcp/agents/readRoleGuard'
import { withIdempotentResponse } from '@/lib/mcp/idempotency/idempotentResponse'
import { wrapMcpRoute } from '@/lib/mcp/routeWrapper'
import { logMinutes, TimeTrackingDisabledError } from "@/lib/timeTracking";
import { timeOperations } from "@/lib/mcp/registry/time";
import { NextRequest, NextResponse } from "next/server";
import { resolveMcpTimeTask } from "@/lib/mcp/operations/time/helpers";

export async function POST(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const resolved = await resolveMcpTimeTask(request, { acceptedFields: Object.keys(timeOperations.log.restRequest.shape) });
  if (resolved.response) return resolved.response;
  const roleRefusal = await requireAgentWriteRole(resolved.ctx);
  if (roleRefusal) return roleRefusal;

  const parsed = timeOperations.log.restRequest.safeParse(resolved.body);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: parsed.error.issues[0].message },
      { status: 400 }
    );
  }
  const { minutes, date, note, timezone_offset_minutes } = parsed.data;

  return withIdempotentResponse(
    { request, operation: 'log_time', ctx: resolved.ctx, projectId: resolved.task.projectId, requestBody: resolved.body },
    async () => {
  try {
    const entry = await logMinutes(
      resolved.ctx.user.id,
      resolved.task.id,
      minutes,
      resolved.ctx.agentId,
      date,
      timezone_offset_minutes,
      note,
      resolved.ctx.teamScope
    );
    return NextResponse.json({ success: true, entry });
  } catch (error) {
    if (error instanceof RangeError) {
      return NextResponse.json(
        { success: false, error: error.message },
        { status: 400 }
      );
    }
    if (error instanceof TimeTrackingDisabledError) {
      return NextResponse.json(
        { success: false, error: error.message },
        { status: 403 }
      );
    }
    throw error;
  }
    },
  );

  })(request)
}
