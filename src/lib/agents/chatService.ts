import type { Agent, User } from "@prisma/client";
import { parseAgentId, parseUserId, type ProjectId } from "@/lib/ids";
import prisma from "@/lib/prisma";
import { randomUUID } from "node:crypto";
import { accessibleAgentWhere } from "@/lib/agents/visibility";
import { getAgentTeamIds } from "@/utils/controllers/agents/boardMembers";
import { ensureChatParticipant, loadSidebarChatAgent, loadUserAgentChatSession, userTeamIds } from "./chatAccess";

export async function openAgentChat({ userId: viewerId, agentId: requestedAgentId, sidebarProjectId, actingAgentId, sessionId, newSession = false }: {
  userId: User["id"];
  agentId: Agent["id"];
  sidebarProjectId?: number;
  actingAgentId?: string | null;
  sessionId?: string;
  newSession?: boolean;
}) {
  const denied = { ok: false as const, status: 404, error: "Agent not found" };
  if ((sessionId || newSession) && sidebarProjectId === undefined) return denied;
  const parsedUserId = parseUserId(viewerId);
  const parsedAgentId = parseAgentId(requestedAgentId);
  if (!parsedUserId.ok || !parsedAgentId.ok) return denied;
  const userId = parsedUserId.value;
  const agentId = parsedAgentId.value;
  const [sidebarAgent, agent] = await Promise.all([
    sidebarProjectId !== undefined ? loadSidebarChatAgent(userId, sidebarProjectId as ProjectId, agentId, actingAgentId) : Promise.resolve(true),
    prisma.agent.findFirst({
      where: {
        id: agentId,
        revokedAt: null,
        ...accessibleAgentWhere(userId),
        AND: [{ OR: [{ crossTeamHomeTeamId: null }, { userId }] }],
      },
      select: { id: true, displayName: true, userId: true, crossTeamHomeTeamId: true },
    }),
  ]);
  if (!sidebarAgent || !agent || agent.crossTeamHomeTeamId != null &&
      (agent.userId !== userId || actingAgentId && actingAgentId !== agent.id)) {
    return denied;
  }

  const needsTeamId = agent.userId !== userId || !sessionId;
  const [agentTeamIds, teamIds] = await Promise.all([
    needsTeamId ? getAgentTeamIds([agent.id]) : Promise.resolve(new Map<string, string | null>()),
    agent.userId !== userId ? userTeamIds(userId) : Promise.resolve([]),
  ]);
  const teamId = agentTeamIds.get(agent.id) ?? null;
  const mayOpen =
    agent.userId === userId ||
    (agent.crossTeamHomeTeamId == null &&
      teamId !== null &&
      teamIds.includes(teamId));
  if (!mayOpen) {
    return denied;
  }
  if (sessionId) {
    const access = await loadUserAgentChatSession({ sessionId, userId, sidebarProjectId, actingAgentId, select: {} });
    if (!access.ok || access.agentId !== agentId) return denied;
    await ensureChatParticipant(sessionId, userId);
    return { ok: true as const, session: { id: sessionId } };
  }
  if (sidebarProjectId !== undefined) {
    const existing = await prisma.chatSession.findUnique({
      where: { userId_agentId: { userId: agent.userId, agentId: agent.id, agentSessionKey: "default" } },
      select: { id: true },
    });
    if (existing) {
      const access = await loadUserAgentChatSession({ sessionId: existing.id, userId, sidebarProjectId, actingAgentId, select: {} });
      if (!access.ok) return denied;
      if (!newSession) {
        await ensureChatParticipant(existing.id, userId);
        return { ok: true as const, session: { id: existing.id } };
      }
    }
  }
  const agentSessionKey = newSession ? randomUUID() : "default";
  const session = await prisma.chatSession.upsert({
    where: { userId_agentId: { userId: agent.userId, agentId: agent.id, agentSessionKey } },
    update: {},
    create: {
      userId: agent.userId,
      agentId: agent.id,
      agentSessionKey,
      teamId,
      title: agent.displayName,
    },
    select: { id: true, teamId: true },
  });
  if (sidebarProjectId === undefined && session.teamId === null && teamId !== null) {
    await prisma.chatSession.updateMany({
      where: { id: session.id, teamId: null },
      data: { teamId },
    });
  }

  const access = await loadUserAgentChatSession({
    sessionId: session.id,
    userId,
    sidebarProjectId,
    actingAgentId,
    select: {},
  });
  if (!access.ok) {
    return denied;
  }
  await ensureChatParticipant(session.id, userId);
  return { ok: true as const, session: { id: session.id } };
}
