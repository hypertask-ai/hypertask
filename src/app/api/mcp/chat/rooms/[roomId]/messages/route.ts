import { internalServerProblem } from "@/lib/api/problemDetails";
import { requireAgentWriteRole } from '@/lib/mcp/agents/readRoleGuard'
import { wrapMcpRoute, checkMcpRouteRateLimit as checkMcpRateLimit, validateMcpRouteAuth as validateMcpAuth } from '@/lib/mcp/routeWrapper'
import { withIdempotentResponse } from '@/lib/mcp/idempotency/idempotentResponse'
import type { McpAuthContext } from '@/lib/mcp/auth/types'
import type { Agent } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { loadAgentTokenRoom } from "@/lib/agents/roomAccess";
import {
  AgentRoomError,
  createAgentRoomReply,
  listAgentRoom,
} from "@/lib/agents/roomService";
import type { AgentId, ProjectId, UserId } from "@/lib/ids";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const optionalText = z.string().optional().catch(undefined);
const roomReplyBodySchema = z.object({
  text: optionalText,
  replyToMessageId: optionalText,
  ticketNumber: optionalText,
});

function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

async function roomAgent(
  request: NextRequest,
  roomId: string,
  requireWrite = false,
): Promise<
  | { response: NextResponse; agentId: null }
  | { response: null; agentId: AgentId | Agent["id"]; ctx: McpAuthContext; projectId: ProjectId | number; principal: import("@/lib/rag/retrieveBoardKnowledge").BoardKnowledgePrincipal }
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
  const checkWriteRole = async () => (requireWrite ? requireAgentWriteRole(ctx) : null);
  const [roomResult, roleResult] = await Promise.allSettled([
    loadAgentTokenRoom(roomId, ctx.agentId as AgentId, { userId: ctx.user.id as UserId, agentId: ctx.agentId as AgentId | null, teamScope: ctx.teamScope }),
    checkWriteRole(),
  ]);
  const room = settledValue(roomResult);
  if (!room) {
    return {
      response: NextResponse.json(
        { success: false, error: "Room not found" },
        { status: 404 },
      ),
      agentId: null,
    };
  }
  const roleRefusal = settledValue(roleResult);
  if (roleRefusal) return { response: roleRefusal, agentId: null };
  return { response: null, agentId: ctx.agentId, ctx, projectId: room.projectId, principal: { userId: ctx.user.id as UserId, agentId: ctx.agentId as AgentId | null, teamScope: ctx.teamScope } };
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
  const auth = await roomAgent(request, roomId, true);
  if (auth.response) return auth.response;
  try {
    const rawBody: unknown = await request.json().catch(() => {
      console.warn("[mcp agent-room] reply body is not valid JSON");
      return null;
    });
    const parsed = roomReplyBodySchema.safeParse(rawBody);
    const body = parsed.success ? parsed.data : null;
    return await withIdempotentResponse(
      { request, operation: 'reply_room_message', ctx: auth.ctx, projectId: auth.projectId, requestBody: { roomId, ...body } },
      async () => {
    const result = await createAgentRoomReply({
      roomId,
      agentId: auth.agentId as AgentId,
      principal: auth.principal,
      text: body?.text ?? "",
      replyToMessageId: body?.replyToMessageId ?? "",
      ticketNumber: body?.ticketNumber ?? null,
    });
    return NextResponse.json({ success: true, ...result });
      },
    );
  } catch (error) {
    if (!(error instanceof AgentRoomError)) return internalServerProblem(error, request, "Failed to post room reply");
    console.error("[mcp agent-room] reply failed", error);
    return NextResponse.json({ success: false, error: error.message }, { status: error.status });
  }

  })(request)
}
