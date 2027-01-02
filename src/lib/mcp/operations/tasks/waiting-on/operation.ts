import { reportMcpOperationCrash } from '@/lib/mcp/operationCrashReport';
import { refusalOf, refusalResponse } from '@/lib/api/refusal';
import { NextRequest, NextResponse } from "next/server";
import { requireAgentWriteRole } from "@/lib/mcp/agents/readRoleGuard";
import {
  wrapMcpRoute,
  validateMcpRouteAuth,
  checkMcpRouteRateLimit,
  mcpRouteUnauthorizedResponse,
  withMcpRouteMutationLease,
} from "@/lib/mcp/routeWrapper";
import type { AgentId, UserId } from "@/lib/ids";
import { findIdParamOutOfRange, idOutOfRangeMessage } from "@/lib/mcp/listParams";
import { setTaskWaitingOn } from "@/lib/tasks/setWaitingOn";
import { loadSessionUserRecord } from "@/lib/auth/sessionUserRecord";
import { refuseUnknownFields } from "@/lib/mcp/registry/task-write-body";
import prisma from "@/lib/prisma";

const ACCEPTED_FIELDS = ["taskId", "userId", "agentId", "blockerCommentId", "reason"];

export async function POST(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
    try {
      const rateLimited = await checkMcpRouteRateLimit(request);
      if (rateLimited) return rateLimited;
      const ctx = await validateMcpRouteAuth(request);
      if (!ctx) return await mcpRouteUnauthorizedResponse(request);
      const roleRefusal = await requireAgentWriteRole(ctx);
      if (roleRefusal) return roleRefusal;
      let body;
      try {
        body = await request.json();
      } catch {
        return NextResponse.json({ success: false, error: "Invalid request body", message: "Request body must be valid JSON" }, { status: 400 });
      }
      const unknownField = refuseUnknownFields(body, ACCEPTED_FIELDS);
      if (unknownField) return unknownField;
      if (!body || Array.isArray(body) || typeof body.taskId !== "number" || !Number.isInteger(body.taskId)
        || (body.userId !== undefined && body.userId !== null && (typeof body.userId !== "number" || !Number.isInteger(body.userId)))
        || (body.agentId !== undefined && body.agentId !== null && typeof body.agentId !== "string")
        || (body.blockerCommentId !== undefined && body.blockerCommentId !== null && (typeof body.blockerCommentId !== "number" || !Number.isInteger(body.blockerCommentId) || body.blockerCommentId <= 0))
        || (body.reason !== undefined && (typeof body.reason !== "string" || body.reason.length > 500))
        || (body.userId === undefined && body.blockerCommentId === undefined && body.agentId === undefined)) {
        return NextResponse.json({ success: false, error: "Provide integer taskId and userId, agentId, and/or blockerCommentId (integer or null)" }, { status: 400 });
      }
      const outOfRange = findIdParamOutOfRange({ taskId: body.taskId, userId: body.userId, blockerCommentId: body.blockerCommentId });
      if (outOfRange) {
        return NextResponse.json({ success: false, error: idOutOfRangeMessage(outOfRange), code: "invalid_field" }, { status: 400 });
      }

      const currentUser = await loadSessionUserRecord(ctx.user.id as UserId);
      const result = await withMcpRouteMutationLease(
        prisma,
        { agentId: ctx.agentId as AgentId | null, userId: ctx.user.id as UserId },
        () => setTaskWaitingOn({
          taskId: body.taskId,
          userId: body.userId,
          waitingAgentId: body.agentId,
          blockerCommentId: body.blockerCommentId,
          reason: body.reason,
          currentUser,
          agentId: ctx.agentId,
          teamScope: ctx.teamScope,
        }),
      );
      if ("message" in result.body) {
        return NextResponse.json({ success: false, error: result.body.message }, { status: result.status });
      }
      return NextResponse.json({ success: true, task: result.body }, { status: result.status });
    } catch (error) {
      const refusal = refusalOf(error);
      if (refusal) return refusalResponse(refusal);
      reportMcpOperationCrash(request, error);
      return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 });
    }
  })(request);
}
