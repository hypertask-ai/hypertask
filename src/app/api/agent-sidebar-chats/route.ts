import { AGENT_STATUS_MAX_AGE_MS } from "@/lib/agentStatus/chip";
import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { loadSidebarChatBoard, loadUserAgentChatSession, userTeamIds } from "@/lib/agents/chatAccess";
import { openAgentChat } from "@/lib/agents/chatService";
import { accessibleAgentWhere } from "@/lib/agents/visibility";
import { agentChatDeliveryMode } from "@/lib/agents/chatAvailability";
import { HTPR_7742_AGENT_CHAT_ALL_FLAG } from "@/lib/flags/definitions/htpr-7742-agent-chat-all";
import { getAgentTeamIds } from "@/utils/controllers/agents/boardMembers";
import { isFeatureEnabled } from "@/lib/flags";
import type { AgentId, UserId } from "@/lib/ids";
import { checkRestRateLimit } from "@/lib/api/rateLimit";
import { browserMutationIsSameOrigin } from "@/lib/agentRuns/service";
import { agentChatSessionSchema, agentChatTargetSchema } from "@/lib/api/bodySchemas";

export const runtime = "nodejs";
const respond = (body: unknown, status = 200) => NextResponse.json(body, {
  status, headers: { "Cache-Control": "private, no-store" },
});

export async function GET(request: NextRequest) {
  const viewer = await getSessionUser(request.headers);
  if (!viewer || viewer.agentId) return respond({ error: "Unauthorized" }, 401);
  const projectId = Number(request.nextUrl.searchParams.get("projectId"));
  const agentId = request.nextUrl.searchParams.get("agentId");
  const before = request.nextUrl.searchParams.get("before");
  const [board, agents, teamIds, chatAllEnabled] = await Promise.all([
    loadSidebarChatBoard(viewer.userId, projectId, viewer.agentId),
    Number.isInteger(projectId) && projectId > 0
      ? prisma.agent.findMany({
          where: {
            revokedAt: null, archivedAt: null,
            ...(agentId ? { id: agentId } : {}),
            ...accessibleAgentWhere(viewer.userId),
            members: { some: { projectId, status: "Accepted" } },
            AND: [{ OR: [{ crossTeamHomeTeamId: null }, { userId: viewer.userId }] }],
          },
          orderBy: [{ displayName: "asc" }, { id: "asc" }],
          select: {
            id: true, userId: true, displayName: true, photoURL: true,
            runtimeType: true, heartbeatAt: true, runtimeGeneration: true,
            crossTeamHomeTeamId: true,
            agentWebhookSubscription: { select: { active: true, events: true } },
          },
          relationLoadStrategy: "join",
        })
      : Promise.resolve([]),
    userTeamIds(viewer.userId),
    isFeatureEnabled(HTPR_7742_AGENT_CHAT_ALL_FLAG, viewer.userId),
  ]);
  if (!board) return respond({ error: "Board not found" }, 404);
  if (before && !agentId) return respond({ error: "Agent sessions unavailable" }, 404);
  if (agents.length === 0) return respond({ success: true, agents: [] });
  const activeSince = new Date(Date.now() - AGENT_STATUS_MAX_AGE_MS);
  const agentIds = agents.map((agent) => agent.id);
  const [agentTeamIds, defaultSessions, runs] = await Promise.all([
    getAgentTeamIds(agentIds),
    prisma.chatSession.findMany({
      where: {
        agentSessionKey: "default",
        OR: agents.map((agent) => ({ userId: agent.userId, agentId: agent.id })),
      },
      select: { id: true, userId: true, agentId: true, teamId: true },
    }),
    typeof prisma.$queryRaw === "function"
      ? prisma.$queryRaw<{ agentId: AgentId }[]>`
          SELECT DISTINCT "agentId" FROM "AgentRun"
          WHERE "agentId" = ANY(${agentIds}::text[])
            AND "status" = 'ACTIVE'
            AND "lastActivityAt" >= ${activeSince}
        `
      : prisma.agentRun.findMany({
          where: {
            agentId: { in: agentIds },
            status: "ACTIVE",
            lastActivityAt: { gte: activeSince },
          },
          select: { agentId: true },
          distinct: ["agentId"],
        }),
  ]);
  const defaultSessionByKey = new Map(defaultSessions.map((session) => [`${session.userId}:${session.agentId}`, session]));
  const working = new Set(runs.map((run) => run.agentId));
  const authorized = (await Promise.all(agents.map(async (agent) => {
    if (agent.runtimeType === "NATIVE" && agent.userId !== viewer.userId) return null;
    const session = defaultSessionByKey.get(`${agent.userId}:${agent.id}`) ?? null;
    if (session) {
      const access = await loadUserAgentChatSession({
        sessionId: session.id, userId: viewer.userId, sidebarProjectId: projectId,
        actingAgentId: viewer.agentId, select: {},
      });
      if (!access.ok) return null;
    } else if (agent.userId !== viewer.userId &&
      !teamIds.includes(agentTeamIds.get(agent.id) ?? "")) return null;
    if (before) {
      const access = await loadUserAgentChatSession({ sessionId: before, userId: viewer.userId,
        sidebarProjectId: projectId, actingAgentId: viewer.agentId, select: {} });
      if (!access.ok || access.agentId !== agent.id) return null;
    }
    return { agent, session };
  }))).filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  type SessionRow = { id: string; title: string | null; updatedAt: Date; createdAt: Date };
  let sessionsByAgent: Map<string, SessionRow[]>;
  if (!before && authorized.length > 1 && typeof prisma.$queryRaw === "function") {
    const userIds = authorized.map(({ agent }) => agent.userId);
    const agentIds = authorized.map(({ agent }) => agent.id);
    const rows = await prisma.$queryRaw<{ ownerUserId: UserId; agentId: AgentId; id: string; title: string | null; updatedAt: Date; createdAt: Date }[]>`
      SELECT a."ownerUserId", a."agentId", s."id", s."title", s."updatedAt", s."createdAt"
      FROM unnest(${userIds}::int[], ${agentIds}::text[]) AS a("ownerUserId", "agentId")
      CROSS JOIN LATERAL (
        SELECT cs."id", cs."title", cs."updatedAt", cs."createdAt"
        FROM "ChatSession" cs
        WHERE cs."userId" = a."ownerUserId"
          AND cs."agentId" = a."agentId"
          AND (cs."userId" = ${viewer.userId} OR cs."teamId" = ANY(${teamIds}::text[]))
        ORDER BY cs."updatedAt" DESC, cs."id" ASC
        LIMIT 51
      ) AS s
    `;
    sessionsByAgent = new Map();
    for (const row of rows) {
      const key = `${row.ownerUserId}:${row.agentId}`;
      const list = sessionsByAgent.get(key) ?? [];
      list.push({ id: row.id, title: row.title, updatedAt: row.updatedAt, createdAt: row.createdAt });
      sessionsByAgent.set(key, list);
    }
  } else {
    const lists = await Promise.all(authorized.map(({ agent }) => prisma.chatSession.findMany({
      where: { userId: agent.userId, agentId: agent.id,
        OR: [{ userId: viewer.userId }, { teamId: { in: teamIds } }] },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      take: 51,
      ...(before ? { cursor: { id: before }, skip: 1 } : {}),
      select: { id: true, title: true, updatedAt: true, createdAt: true },
    })));
    sessionsByAgent = new Map(authorized.map(({ agent }, index) => [`${agent.userId}:${agent.id}`, lists[index]]));
  }
  const authorizedAgents = authorized.map(({ agent, session }) => {
    const sessions = sessionsByAgent.get(`${agent.userId}:${agent.id}`) ?? [];
    return {
      id: agent.id, displayName: agent.displayName, photoURL: agent.photoURL,
      runtimeType: agent.runtimeType, sessionId: session?.id ?? null,
      sessions: sessions.slice(0, 50), hasMoreSessions: sessions.length > 50,
      status: working.has(agent.id) ? "working" : null,
      deliveryMode: agentChatDeliveryMode({ heartbeatAt: agent.heartbeatAt, subscription: agent.agentWebhookSubscription }, new Date(), chatAllEnabled),
    };
  });
  return respond({ success: true, agents: authorizedAgents });
}

export async function POST(request: NextRequest) {
  const viewer = await getSessionUser(request.headers);
  if (!viewer || viewer.agentId) return respond({ error: "Unauthorized" }, 401);
  if (viewer.source !== "cli-bearer" && !browserMutationIsSameOrigin(request)) return respond({ error: "Cross-origin request rejected" }, 403);
  const limited = await checkRestRateLimit(viewer.userId, "write");
  if (limited) return limited;
  const body = await request.json().catch((error: unknown) => {
    console.warn("[agent-sidebar-chats] unreadable request body", error instanceof Error ? error.name : "unknown");
    return null;
  });
  const target = agentChatTargetSchema.safeParse(body);
  if (!target.success) return respond({ error: "projectId and agentId are required" }, 400);
  const options = agentChatSessionSchema.safeParse(body);
  if (!options.success || (options.data.newSession && options.data.sessionId)) {
    return respond({ error: "Choose a new or existing session" }, 400);
  }
  const access = await openAgentChat({
    userId: viewer.userId, agentId: target.data.agentId,
    sidebarProjectId: target.data.projectId, actingAgentId: viewer.agentId,
    sessionId: options.data.sessionId, newSession: options.data.newSession,
  });
  if (!access.ok) return respond({ error: access.error }, access.status);
  return respond({ success: true, session: access.session });
}
