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
import { setTaskTracking, type TaskTrackingAction } from "@/lib/tasks/taskTracking";
import { refuseUnknownFields } from "@/lib/mcp/registry/task-write-body";
import prisma from "@/lib/prisma";

const ACTIONS = ["follow", "unfollow", "star", "unstar", "remind", "read"] as const;
const ACCEPTED_FIELDS = ["action", "taskId", "remindAt"];

export async function POST(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
    try {
      const rateLimited = await checkMcpRouteRateLimit(request);
      if (rateLimited) return rateLimited;
      const ctx = await validateMcpRouteAuth(request);
      if (!ctx) return await mcpRouteUnauthorizedResponse(request);
      let body;
      try {
        body = await request.json();
      } catch {
        return NextResponse.json({ success: false, error: "Invalid request body", message: "Request body must be valid JSON" }, { status: 400 });
      }
      const action = body?.action;
      if (action !== "read") {
        const roleRefusal = await requireAgentWriteRole(ctx);
        if (roleRefusal) return roleRefusal;
      }
      const unknownField = refuseUnknownFields(body, ACCEPTED_FIELDS);
      if (unknownField) return unknownField;
      if (
        !body ||
        Array.isArray(body) ||
        !ACTIONS.includes(action) ||
        typeof body.taskId !== "number" ||
        !Number.isInteger(body.taskId) ||
        body.taskId <= 0 ||
        (body.remindAt !== undefined && body.remindAt !== null && typeof body.remindAt !== "string")
      ) {
        return NextResponse.json({ success: false, error: `Provide action (${ACTIONS.join(", ")}) and integer taskId` }, { status: 400 });
      }
      if (action === "remind" && (typeof body.remindAt !== "string" || body.remindAt === "")) {
        return NextResponse.json({ success: false, error: "remind requires remindAt (ISO 8601 date time)" }, { status: 400 });
      }
      const outOfRange = findIdParamOutOfRange({ taskId: body.taskId });
      if (outOfRange) {
        return NextResponse.json({ success: false, error: idOutOfRangeMessage(outOfRange), code: "invalid_field" }, { status: 400 });
      }

      const tracked = () => setTaskTracking({
        action: action as TaskTrackingAction,
        taskId: body.taskId,
        remindAt: body.remindAt,
        currentUser: { id: ctx.user.id },
        agentId: ctx.agentId as AgentId | null,
        teamScope: ctx.teamScope,
      });
      const result = action === "read"
        ? await tracked()
        : await withMcpRouteMutationLease(
            prisma,
            { agentId: ctx.agentId as AgentId | null, userId: ctx.user.id as UserId },
            tracked,
          );
      if ("message" in result.body) {
        return NextResponse.json({ success: false, error: result.body.message }, { status: result.status });
      }
      return NextResponse.json({ success: true, ...result.body }, { status: result.status });
    } catch (error) {
      const refusal = refusalOf(error);
      if (refusal) return refusalResponse(refusal);
      reportMcpOperationCrash(request, error);
      return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 });
    }
  })(request);
}
