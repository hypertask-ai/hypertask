import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport'
import { refusalOf, refusalResponse } from '@/lib/api/refusal'
import { requireAgentWriteRole } from '@/lib/mcp/agents/readRoleGuard'
import { wrapMcpRoute, validateMcpRouteAuth as validateMcpAuth, checkMcpRouteRateLimit as checkMcpRateLimit } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from "next/server";

import { applyView } from "@/lib/mcp/views/services";
import { isViewCallerError, plainViewError, viewMutationRefusal } from "@/lib/mcp/views/viewRefusal";
import type { ApplyViewResponse, ViewIdRestParams } from "@/lib/mcp/registry/views";

export async function POST(request: NextRequest, props: { params: Promise<ViewIdRestParams> }) {
  return wrapMcpRoute(async (request: NextRequest) => {
  try {
    const rateLimited = await checkMcpRateLimit(request);
    if (rateLimited) return rateLimited;
    const ctx = await validateMcpAuth(request);

    if (!ctx) {
      return NextResponse.json(
        { success: false, error: "Unauthorized. Invalid or missing authentication token." },
        { status: 401 },
      );
    }
    const roleRefusal = await requireAgentWriteRole(ctx);
    if (roleRefusal) return roleRefusal;
    const { viewId } = await props.params;
    const result = await applyView({ viewId, userId: ctx.user.id, agentId: ctx.agentId, teamScope: ctx.teamScope });
    return NextResponse.json({ success: true, ...result } satisfies ApplyViewResponse);
  } catch (error) {
    const refusal = refusalOf(error)
    if (refusal) return refusalResponse(refusal)
    if (!isViewCallerError(error)) reportMcpOperationCrash(request, error)
    return isViewCallerError(error) ? viewMutationRefusal(error) : plainViewError(error);
  }

  })(request)
}
