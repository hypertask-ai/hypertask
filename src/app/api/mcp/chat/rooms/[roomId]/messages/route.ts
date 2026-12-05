import { requireAgentWriteRole } from '@/lib/mcp/agents/readRoleGuard'
import { wrapMcpRoute, checkMcpRouteRateLimit as checkMcpRateLimit, validateMcpRouteAuth as validateMcpAuth } from '@/lib/mcp/routeWrapper'
import type { McpAuthContext } from '@/lib/mcp/auth/types'
import { NextRequest, NextResponse } from "next/server";

import { loadAgentTokenRoom } from "@/lib/agents/roomAccess";
import {
  AGENT_ROOM_MAX_MESSAGE_LENGTH,
  AgentRoomError,
  createAgentRoomReply,
  listAgentRoom,
} from "@/lib/agents/roomService";
import { z } from "zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const roomReplyBodySchema = z.looseObject({
  text: z.string().trim().min(1).max(AGENT_ROOM_MAX_MESSAGE_LENGTH),
  replyToMessageId: z.string().trim().min(1),
});

async function roomAgent(
  request: NextRequest,
  roomId: string,
): Promise<
  | { response: NextResponse; agentId: null }
  | { response: null; agentId: string; ctx: McpAuthContext; principal: import("@/lib/rag/retrieveBoardKnowledge").BoardKnowledgePrincipal }
> {
  const rateLimited = await checkMcpRateLimit(request);
  if (rateLimited) return { response: rateLimited, agentId: null };
  const ctx = await validateMcpAuth(request);
  if (!ctx) {
    return {
      response: NextResponse.json(
        { success: false, error: "Unauthorized. Invalid or missing authentication token." },
        { status: 401 },
      ),
      agentId: null,
    };
  }
  if (!ctx.agentId) {
    return {
      response: NextResponse.json(
        { success: false, error: "Agent rooms require an agent token" },
        { status: 403 },
      ),
      agentId: null,
    };
  }
  if (!(await loadAgentTokenRoom(roomId, ctx.agentId, { userId: ctx.user.id, agentId: ctx.agentId, teamScope: ctx.teamScope }))) {
    return {
      response: NextResponse.json(
        { success: false, error: "Room not found" },
        { status: 404 },
      ),
      agentId: null,
    };
  }
  return { response: null, agentId: ctx.agentId, ctx, principal: { userId: ctx.user.id, agentId: ctx.agentId, teamScope: ctx.teamScope } };
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ roomId: string }> },
) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const { roomId } = await params;
  const auth = await roomAgent(request, roomId);
  if (auth.response) return auth.response;
  try {
    return NextResponse.json({ success: true, ...(await listAgentRoom(roomId, new Date(), auth.principal)) });
  } catch (error) {
    console.error("[mcp agent-room] transcript failed", error);
    return NextResponse.json(
      { success: false, error: "Failed to load room transcript" },
      { status: 500 },
    );
  }

  })(request)
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ roomId: string }> },
) {
  return wrapMcpRoute(async (request: NextRequest) => {
  const { roomId } = await params;
  const auth = await roomAgent(request, roomId);
  if (auth.response) return auth.response;
  const roleRefusal = await requireAgentWriteRole(auth.ctx);
  if (roleRefusal) return roleRefusal;
  try {
    const parsedBody = roomReplyBodySchema.safeParse(
      await request.json().catch(() => null),
    );
    if (!parsedBody.success) {
      const textFailed = parsedBody.error.issues.some(
        (issue) => issue.path[0] !== "replyToMessageId",
      );
      const error = textFailed
        ? `text must be 1 to ${AGENT_ROOM_MAX_MESSAGE_LENGTH} characters`
        : "replyToMessageId is required";
      return NextResponse.json({ success: false, error }, { status: 400 });
    }
    const { text, replyToMessageId, ticketNumber } = parsedBody.data;
    const result = await createAgentRoomReply({
      roomId,
      agentId: auth.agentId,
      principal: auth.principal,
      text,
      replyToMessageId,
      ticketNumber: typeof ticketNumber === "string" ? ticketNumber : null,
    });
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    console.error("[mcp agent-room] reply failed", error);
    const status = error instanceof AgentRoomError ? error.status : 500;
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Failed to post room reply",
      },
      { status },
    );
  }

  })(request)
}
