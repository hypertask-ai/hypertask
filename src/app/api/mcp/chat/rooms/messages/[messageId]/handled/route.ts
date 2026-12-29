import { wrapMcpRoute, checkMcpRouteRateLimit as checkMcpRateLimit, validateMcpRouteAuth as validateMcpAuth } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes";

import { loadAgentTokenRoom } from "@/lib/agents/roomAccess";
import type { AgentId, UserId } from "@/lib/ids";
import { markAgentRoomMessageHandled } from "@/lib/agents/roomService";

export const runtime = "nodejs";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ messageId: string }> },
) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const rateLimited = await checkMcpRateLimit(request);
  if (rateLimited) return rateLimited;
  const ctx = await validateMcpAuth(request);
  if (!ctx) {
    return NextResponse.json(
      { success: false, error: "Unauthorized. Invalid or missing authentication token." },
      { status: 401 },
    );
  }
  if (!ctx.agentId) {
    return NextResponse.json(
      { success: false, error: "Agent rooms require an agent token" },
      { status: 403 },
    );
  }
  const { messageId } = await params;
  const delivery = await prisma.agentRoomDelivery.findUnique({
    relationLoadStrategy: "join",
    where: {
      messageId_agentId: { messageId, agentId: ctx.agentId },
    },
    select: { message: { select: { roomId: true, taskId: true } } },
  });
  if (
    !delivery ||
    !(await loadAgentTokenRoom(delivery.message.roomId, ctx.agentId as AgentId, { userId: ctx.user.id as UserId, agentId: ctx.agentId as AgentId | null, teamScope: ctx.teamScope }))
  ) {
    return NextResponse.json(
      { success: false, error: "Pending room message not found" },
      { status: 404 },
    );
  }
  if (ctx.teamScope != null && delivery.message.taskId != null && !await prisma.task.findFirst({ where: { id: delivery.message.taskId, project: projectContentAccessWhere(ctx.user.id, ctx.agentId, ctx.teamScope) }, select: { id: true } })) return NextResponse.json({ success: false, error: "Pending room message not found" }, { status: 404 });
  await markAgentRoomMessageHandled({ messageId, agentId: ctx.agentId as AgentId, principal: { userId: ctx.user.id as UserId, agentId: ctx.agentId as AgentId | null, teamScope: ctx.teamScope } });
  return NextResponse.json({ success: true });

  })(request)
}
