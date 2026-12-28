import { haiku55ModelEnabled } from "@/app/api/ai/_lib/planGate";
import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";
import type { AgentScopes } from "@/lib/mcp/agents/scopes";
import { workingOnByAgent } from "@/lib/agents/working";
import { ownedAgentSlugs } from "@/lib/agents/ownedSlugs";
import { assignAgentSlugs } from "@/lib/agents/slug";
import { maskAgentProviderKey } from "@/lib/agents/maskAgentProviderKey";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { crossTeamRequestFence } from "@/lib/auth/crossTeamContext";
import {
  aiAllowancePeriod,
  parseAllowanceTeamStamp,
} from "@/lib/aiAllowancePolicy";
import { heartbeatAllowanceNoticeId } from "@/app/api/ai/_lib/heartbeatExecution";
import { agentMessageMarker } from "@/lib/nativeAgent/agentMessageEnvelope";
import { isOwnerOrQaUserId } from "@/lib/flags";
import { getAiModelOptionById } from "@/lib/aiModelOptions";
import { ensureDefaultAgentsOnAccessibleTeams } from "@/utils/controllers/agents/ensureDefaultTeamAgent";
import type { AgentId, UserId } from "@/lib/ids";

const MAX_AGENTS = 200;

const startQuery = <T,>(query: PromiseLike<T>): Promise<T> => {
  const started = new Promise<T>((resolve, reject) => {
    query.then(resolve, reject);
  });
  started.catch((error: unknown) => {
    console.warn("[agents owned] Query failed", error instanceof Error ? error.name : "unknown");
  });
  return started;
};

export const runtime = "nodejs";

async function loadOwnedAgentLastCommentsRaw(
  agentIds: string[],
  userId: UserId | number,
): Promise<{ agentId: AgentId | string | null; createdAt: Date | null }[]> {
  const rows = await prisma.$queryRaw<
    { agentId: AgentId | string; createdAt: Date | string | null }[]
  >`
    SELECT a."agentId", latest."createdAt"
    FROM unnest(${agentIds}::text[]) AS a("agentId")
    CROSS JOIN LATERAL (
      SELECT c."createdAt"
      FROM "Comment" c
      INNER JOIN "Task" t ON t."id" = c."taskId"
      INNER JOIN "Project" p ON p."id" = t."projectId"
      WHERE c."agentId" = a."agentId"
        AND p."teamId" IS NOT NULL
        AND (
          p."ownerId" = ${userId}
          OR EXISTS (
            SELECT 1
            FROM "Member" m
            WHERE m."projectId" = p."id"
              AND m."userId" = ${userId}
              AND m."agentId" IS NULL
          )
        )
      ORDER BY c."createdAt" DESC
      LIMIT 1
    ) AS latest
  `;
  return rows.map((row) => ({
    agentId: row.agentId,
    createdAt:
      row.createdAt == null
        ? null
        : row.createdAt instanceof Date
          ? row.createdAt
          : new Date(row.createdAt),
  }));
}

async function chatSummaryByAgent(userId: UserId | number): Promise<{
  unreadByAgent: Map<string, number>;
  lastChatMessageByAgent: Map<string, Date>;
}> {
  const rows = await prisma.$queryRaw<
    { agentId: AgentId | string; unread: bigint; lastMessageAt: Date }[]
  >`
    SELECT
      s."agentId" AS "agentId",
      COUNT(m.id) FILTER (
        WHERE m."createdAt" > COALESCE(p."lastReadAt", p."joinedAt")
          AND (m."authorUserId" IS NULL OR m."authorUserId" <> ${userId})
      ) AS unread,
      MAX(m."createdAt") AS "lastMessageAt"
    FROM "ChatSessionParticipant" p
    JOIN "ChatSession" s ON s.id = p."sessionId"
    JOIN "ChatMessage" m ON m."sessionId" = s.id
    WHERE p."userId" = ${userId}
      AND s."agentId" IS NOT NULL
    GROUP BY s."agentId"
  `;
  const unreadByAgent = new Map<string, number>();
  const lastChatMessageByAgent = new Map<string, Date>();
  for (const row of rows) {
    unreadByAgent.set(row.agentId, Number(row.unread));
    lastChatMessageByAgent.set(row.agentId, row.lastMessageAt);
  }
  return { unreadByAgent, lastChatMessageByAgent };
}

export async function GET(request: NextRequest) {
  const userId = (await getSessionUser(request.headers))?.userId;
  if (!userId) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 },
    );
  }
  const chatSummaryPromise = startQuery(chatSummaryByAgent(userId));
  const haiku55EnabledPromise = startQuery(haiku55ModelEnabled(userId));
  const seedPromise = startQuery(
    isOwnerOrQaUserId(userId).then((eligible) =>
      eligible ? ensureDefaultAgentsOnAccessibleTeams(userId, prisma) : 0,
    ),
  );
  const queryOwnedAgents = () => prisma.agent.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    take: MAX_AGENTS,
    select: {
      id: true,
      displayName: true,
      visibility: true,
      photoURL: true,
      createdAt: true,
      revokedAt: true,
      archivedAt: true,
      permissions: true,
      runtimeType: true,
      prompt: true,
      modelOptionId: true,
      heartbeatAt: true,
      byokApiKeys: {
        where: { enabled: true },
        orderBy: { provider: "asc" },
        select: { provider: true, ciphertext: true },
      },
      members: {
        where: {
          status: "Accepted",
          project: { status: "Normal", ...getProjectWhere(userId) },
        },
        select: {
          project: {
            select: {
              id: true,
              name: true,
              title: true,
              team: { select: { id: true, title: true } },
            },
          },
        },
      },
    },
  });
  const initialAgentsPromise = startQuery(queryOwnedAgents());
  const [seededCount, initialAgents] = await Promise.all([
    seedPromise,
    initialAgentsPromise,
  ]);
  const agents = seededCount > 0 ? await queryOwnedAgents() : initialAgents;
  const slugsPromise =
    agents.length < MAX_AGENTS
      ? Promise.resolve(assignAgentSlugs(agents))
      : startQuery(ownedAgentSlugs(userId as UserId));

  const agentIds = agents.map((agent) => agent.id);
  const nativeIds = agents
    .filter((agent) => agent.runtimeType === "NATIVE")
    .map((agent) => agent.id);
  const period = nativeIds.length > 0 ? aiAllowancePeriod() : null;
  const workingByAgentPromise = startQuery(workingOnByAgent(agentIds as AgentId[], userId as UserId));
  const noticesPromise = period
    ? startQuery(
        prisma.notification.findMany({
          where: {
            type: "AgentMessage",
            userId,
            fromAgentId: { in: nativeIds },
            createdAt: { gte: new Date(`${period.startDate}T00:00:00.000Z`) },
          },
          select: { fromAgentId: true, message: true },
        }),
      )
    : Promise.resolve([]);

  type LastCommentRow = { agentId: AgentId | string | null; createdAt: Date | null };
  const loadLastCommentsGroupBy = () =>
    prisma.comment.groupBy({
        by: ["agentId"],
        where: {
          agentId: { in: agents.map((agent) => agent.id) },
          task: { project: getProjectWhere(userId) },
        },
        _max: { createdAt: true },
      });
  const lastCommentsPromise: Promise<LastCommentRow[]> = agents.length
    ? startQuery(
        typeof prisma.$queryRaw === "function" && !crossTeamRequestFence()
          ? loadOwnedAgentLastCommentsRaw(agentIds, userId)
          : loadLastCommentsGroupBy().then((rows) =>
              rows.map((row) => ({
                agentId: row.agentId,
                createdAt: row._max?.createdAt ?? null,
              })),
            ),
      )
    : Promise.resolve([]);

  const [
    slugs,
    workingByAgent,
    chatSummary,
    notices,
    haiku55Enabled,
    lastComments,
  ] = await Promise.all([
    slugsPromise,
    workingByAgentPromise,
    chatSummaryPromise,
    noticesPromise,
    haiku55EnabledPromise,
    lastCommentsPromise,
  ]);
  const lastCommentByAgent = new Map<string, Date | null>(
    lastComments.flatMap((row): [string, Date | null][] =>
      row.agentId ? [[row.agentId, row.createdAt]] : [],
    ),
  );
  const { unreadByAgent, lastChatMessageByAgent } = chatSummary;

  const outOfTokensByAgent = new Set<string>();
  if (period) {
    for (const notice of notices) {
      if (!notice.fromAgentId) continue;
      if (
        !notice.message?.startsWith(
          agentMessageMarker(heartbeatAllowanceNoticeId(notice.fromAgentId as AgentId, period.key)),
        )
      ) {
        continue;
      }
      outOfTokensByAgent.add(notice.fromAgentId);
      const chargedTeamId = parseAllowanceTeamStamp(notice.message);
      if (!chargedTeamId) continue;
      for (const agent of agents) {
        if (agent.runtimeType !== "NATIVE") continue;
        if (
          agent.members.some(({ project }) => project.team?.id === chargedTeamId)
        ) {
          outOfTokensByAgent.add(agent.id);
        }
      }
    }
  }

  return NextResponse.json({
    success: true,
    agents: agents.map(({ permissions, members, byokApiKeys, ...agent }) => ({
      providerKey: maskAgentProviderKey(byokApiKeys),
      ...agent,
      modelOptionId: haiku55Enabled ? getAiModelOptionById(agent.modelOptionId, true)?.id ?? agent.modelOptionId : agent.modelOptionId,
      slug: slugs.get(agent.id) ?? agent.id,
      createdAt: agent.createdAt.toISOString(),
      revokedAt: agent.revokedAt?.toISOString() ?? null,
      archivedAt: agent.archivedAt?.toISOString() ?? null,
      heartbeatAt: agent.heartbeatAt?.toISOString() ?? null,
      lastPostedAt: lastCommentByAgent.get(agent.id)?.toISOString() ?? null,
      lastChatMessageAt: lastChatMessageByAgent.get(agent.id)?.toISOString() ?? null,
      working: workingByAgent.get(agent.id) ?? null,
      unreadCount: unreadByAgent.get(agent.id) ?? 0,
      outOfTokens: outOfTokensByAgent.has(agent.id),
      postsToImportant:
        (permissions as AgentScopes | null)?.postsToImportant !== false,
      boards: members.map(({ project }) => ({
        id: project.id,
        name: project.title ?? project.name,
        teamId: project.team?.id ?? null,
        teamName: project.team?.title ?? null,
      })),
    })),
  });
}
