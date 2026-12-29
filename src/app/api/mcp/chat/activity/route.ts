import type { AgentId, UserId } from "@/lib/ids";
import { TaskTeamScopeError } from "@/lib/mcp/tasks/agentMutationFence";
import { wrapMcpRoute, checkMcpRouteRateLimit as checkMcpRateLimit, validateMcpRouteAuth as validateMcpAuth } from '@/lib/mcp/routeWrapper'
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { chatContentScopeWhere } from "@/lib/agents/chatContentScope";
import prisma from "@/lib/prisma";
import { broadcastChatSession } from "@/lib/agents/chatBroadcast";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_ACTIVITY_LENGTH = 2000;
const ACTIVITY_ID_PREFIX = "loop-activity-";
const CLIENT_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
const TEXT_ERROR = `text must be 1 to ${MAX_ACTIVITY_LENGTH} characters`;
const CLIENT_ID_ERROR = "clientMessageId must be 8 to 64 letters, digits, dashes or underscores";

const activityBodySchema = z.object(
  {
    text: z
      .string(TEXT_ERROR)
      .trim()
      .refine((text) => text.length > 0 && text.length <= MAX_ACTIVITY_LENGTH, TEXT_ERROR),
    clientMessageId: z.string(CLIENT_ID_ERROR).regex(CLIENT_ID_PATTERN, CLIENT_ID_ERROR),
  },
  TEXT_ERROR
);

function requireAgentToken(ctxAgentId: string | null): NextResponse | null {
  if (ctxAgentId) return null;
  return NextResponse.json(
    { success: false, error: "Agent Chat activity requires an agent token" },
    { status: 403 }
  );
}

function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

export async function POST(request: NextRequest) {
  return wrapMcpRoute(async (request: NextRequest) => {
  try {
    const rateLimited = await checkMcpRateLimit(request);
    if (rateLimited) return rateLimited;
    const ctx = await validateMcpAuth(request);
    if (!ctx) {
      return NextResponse.json(
        { success: false, error: "Unauthorized. Invalid or missing authentication token." },
        { status: 401 }
      );
    }
    const agentGate = requireAgentToken(ctx.agentId);
    if (agentGate) return agentGate;
    const tokenAgentId = ctx.agentId as string;

    const parsed = activityBodySchema.safeParse(await request.json().catch((error: unknown) => {
      console.warn("[mcp chat activity] Could not parse the request body", error instanceof Error ? error.name : "unknown");
      return null;
    }));
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: parsed.error.issues[0].message },
        { status: 400 }
      );
    }
    const { text, clientMessageId } = parsed.data;

    const findAgent = async () => prisma.agent.findFirst({
      where: { id: tokenAgentId, revokedAt: null },
      select: { id: true, userId: true },
    });
    const loadScope = async () => chatContentScopeWhere({ userId: ctx.user.id as UserId, agentId: ctx.agentId as AgentId | null, teamScope: ctx.teamScope });
    const [agentResult, scopeResult] = await Promise.allSettled([
      findAgent(),
      loadScope(),
    ]);
    const agent = settledValue(agentResult);
    if (!agent) {
      return NextResponse.json(
        { success: false, error: "Agent not found" },
        { status: 404 }
      );
    }

    const contentScope = settledValue(scopeResult);
    let session = await prisma.chatSession.findFirst({
      where: { userId: agent.userId, agentId: agent.id, ...contentScope },
      select: { id: true },
    });
    if (!session) {
      const [created] = await prisma.chatSession.createManyAndReturn({
        data: [{ userId: agent.userId, agentId: agent.id }],
        skipDuplicates: true,
        select: { id: true },
      });
      session = created ?? await prisma.chatSession.findFirst({
        where: { userId: agent.userId, agentId: agent.id, ...contentScope },
        select: { id: true },
      });
      if (!session) {
        return NextResponse.json(
          { success: false, error: "Session not found" },
          { status: 404 }
        );
      }
    }

    const messageId = `${ACTIVITY_ID_PREFIX}${tokenAgentId}-${clientMessageId}`;
    const sessionId = session.id;
    const persist = async (db: import("@prisma/client").Prisma.TransactionClient) => {
      if (ctx.teamScope != null) {
        await db.$queryRaw`SELECT id FROM "ChatSession" WHERE id = ${sessionId} FOR UPDATE`;
        if (!await db.chatSession.findFirst({ where: { id: sessionId, ...await chatContentScopeWhere({ userId: ctx.user.id as UserId, agentId: ctx.agentId as AgentId | null, teamScope: ctx.teamScope }, db) }, select: { id: true } })) throw new TaskTeamScopeError();
      }
      const inserted = await db.chatMessage.createMany({
        data: [
          {
            id: messageId,
            sessionId: sessionId,
            content: text,
            role: "assistant",
            isDelivered: true,
            authorAgentId: tokenAgentId,
          },
        ],
        skipDuplicates: true,
      });

      if (inserted.count === 0) {
        const existing = await db.chatMessage.findUnique({
          where: { id: messageId },
          select: { sessionId: true },
        });
        if (existing?.sessionId !== sessionId) {
          return NextResponse.json(
            { success: false, error: "clientMessageId already used" },
            { status: 409 }
          );
        }
      }

      await db.chatSession.update({
        where: { id: sessionId },
        data: { updatedAt: new Date() },
      });
      return inserted;
    };
    const inserted = ctx.teamScope != null ? await prisma.$transaction(persist, { isolationLevel: 'Serializable' }) : await persist(prisma);
    if (inserted instanceof NextResponse) return inserted;
    await broadcastChatSession(session.id, [agent.userId]);

    return NextResponse.json({ success: true, duplicate: inserted.count === 0 });
  } catch (error: unknown) {
    if (error instanceof TaskTeamScopeError) return NextResponse.json({ success: false, error: error.message }, { status: 404 });
    console.error("[mcp chat] POST activity failed:", error);
    return NextResponse.json(
      { success: false, error: "Failed to add chat activity" },
      { status: 500 }
    );
  }

  })(request)
}
