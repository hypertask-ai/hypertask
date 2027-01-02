import type { Prisma } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { crossTeamAgentsEnabled, ownerTeamWhere } from "@/lib/agents/crossTeam";
import { maskAgentProviderKey } from "@/lib/agents/maskAgentProviderKey";
import {
  agentTokenCredentialFields,
  createMcpToken,
} from "@/lib/mcp/auth";
import { getAccessibleAgentBoard } from "@/utils/controllers/agents/boardMembers";
import { getAgentTeamId } from "@/utils/controllers/agents/teamScope";
import { hasTeamMembershipAccess } from "@/utils/controllers/teams/hasTeamMembershipAccess";
import type { AgentScopes } from "@/lib/mcp/agents/scopes";
import { boardAgentVisibilityWhere } from "@/lib/agents/visibility";
import { getSessionUser } from "@/lib/auth/getSessionUser";
import { isOwnerOrQaUserId } from "@/lib/flags";
import { isManagerClassAgentName, MANAGER_NAME_LOCKED_ERROR } from "@/lib/flags/managerLease";
import {
  ensureDefaultTeamAgent,
  lockTeamAgentSeed,
} from "@/utils/controllers/agents/ensureDefaultTeamAgent";
import type { AgentId, UserId } from "@/lib/ids";

const createAgentSchema = z.object({
  displayName: z.string(),
  photoURL: z.string().optional(),
  projectId: z.coerce.number().int().positive().max(2147483647),
  runtimeType: z.enum(["NATIVE", "EXTERNAL"]).optional(),
  prompt: z.string().optional(),
});

async function getCurrentUser(request: NextRequest) {
  const session = await getSessionUser(request.headers);
  return session ? { id: session.userId, agentId: session.agentId } : null;
}

export async function GET(request: NextRequest) {
  const user = await getCurrentUser(request);
  if (!user?.id) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 },
    );
  }
  const currentUserId = user.id;

  const teamId = new URL(request.url).searchParams.get("teamId")?.trim();
  if (!teamId) {
    return NextResponse.json(
      { success: false, error: "teamId is required" },
      { status: 400 },
    );
  }

  const [hasAccess, isOwnerOrQa, crossTeamEnabled, ownedTeam] = await Promise.all([
    hasTeamMembershipAccess(currentUserId, teamId),
    isOwnerOrQaUserId(currentUserId),
    crossTeamAgentsEnabled(currentUserId),
    prisma.team?.findFirst
      ? prisma.team.findFirst({
          where: { id: teamId, ...ownerTeamWhere(currentUserId as UserId) },
          select: { id: true },
        })
      : Promise.resolve(null),
  ]);
  if (!hasAccess) {
    return NextResponse.json(
      { success: false, error: "Team access denied" },
      { status: 403 },
    );
  }
  const canListOwnedAcrossTeams = crossTeamEnabled && Boolean(ownedTeam);
  const teamMember: Prisma.AgentWhereInput = {
    members: {
      some: {
        ...(crossTeamEnabled ? { status: "Accepted" } : {}),
        project: { teamId },
      },
    },
  };
  const ownedUnattached = {
    userId: currentUserId,
    members: { none: {} },
    revokedAt: null,
    archivedAt: null,
  };

  const ownedEligible = {
    userId: currentUserId,
    revokedAt: null,
    archivedAt: null,
  };

  const loadAgents = () => prisma.agent.findMany({
    relationLoadStrategy: "join",
    where: {
      AND: [
        boardAgentVisibilityWhere(currentUserId as UserId),
        ...(crossTeamEnabled ? [{ OR: [
          { credentialTeamId: teamId },
          { credentialTeamId: null, credentialTeamAccessBinding: null },
        ] }] : []),
        canListOwnedAcrossTeams
          ? { OR: [teamMember, ownedEligible] }
          : { OR: [teamMember, ownedUnattached] },
      ],
    },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      displayName: true,
      visibility: true,
      photoURL: true,
      createdAt: true,
      revokedAt: true,
      crossTeamHomeTeamId: true,
      crossTeamAccessGranted: true,
      userId: true,
      mcpTokenJti: true,
      mcpTokenExpiresAt: true,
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
        ...(crossTeamEnabled ? { where: { status: "Accepted", project: { teamId } } } : {}),
        orderBy: { id: "asc" },
        select: {
          project: {
            select: { id: true, name: true, teamId: true, title: true },
          },
        },
      },
    },
  });

  const [seeded, initialAgents] = await Promise.all([
    isOwnerOrQa
      ? ensureDefaultTeamAgent(currentUserId, teamId, prisma)
      : Promise.resolve(null),
    loadAgents(),
  ]);
  const agents = seeded && (seeded.created || !initialAgents.some((agent) => agent.id === seeded.id))
    ? await loadAgents()
    : initialAgents;

  const scopedAgents = agents.filter(
    (agent) =>
      crossTeamEnabled ||
      (agent.crossTeamAccessGranted && agent.crossTeamHomeTeamId
        ? agent.crossTeamHomeTeamId === teamId
        : (agent.userId === currentUserId && agent.members.length === 0) ||
          getAgentTeamId(
            agent.members.map(({ project: memberProject }) => memberProject.teamId),
          ) === teamId),
  );

  const agentIds = scopedAgents.map((a) => a.id);
  const lastPostedByAgentId = new Map<string, string>();
  const lastOAuthByAgentId = new Map<
    string,
    { clientId: string; clientName: string | null; lastAuthorizedAt: string }
  >();

  if (agentIds.length > 0) {
    type CommentRow = { agentId: AgentId | null; createdAt: Date | string | null };
    type OAuthRow = { agent_id: string | null; clientId: string; clientName: string | null; createdAt: Date | string };
    const toIso = (value: Date | string) => (value instanceof Date ? value : new Date(value)).toISOString();
    const raw = typeof prisma.$queryRaw === "function";
    const [lastPosts, usedCodes] = await Promise.all([
      raw
        ? prisma.$queryRaw<{ agentId: AgentId; createdAt: Date | string }[]>`
            SELECT a."agentId", latest."createdAt"
            FROM unnest(${agentIds}::text[]) AS a("agentId")
            CROSS JOIN LATERAL (
              SELECT c."createdAt"
              FROM "Comment" c
              INNER JOIN "Task" t ON t."id" = c."taskId"
              INNER JOIN "Project" p ON p."id" = t."projectId"
              WHERE c."agentId" = a."agentId"
                AND p."teamId" = ${teamId}
              ORDER BY c."createdAt" DESC
              LIMIT 1
            ) AS latest
          `.then((rows): CommentRow[] => rows.map((row) => ({ agentId: row.agentId, createdAt: row.createdAt })))
        : prisma.comment.groupBy({
            by: ["agentId"],
            where: { agentId: { in: agentIds }, task: { project: { teamId } } },
            _max: { createdAt: true },
          }).then((rows): CommentRow[] => rows.map((row) => ({ agentId: row.agentId as AgentId | null, createdAt: row._max.createdAt }))),
      raw
        ? prisma.$queryRaw<{ agent_id: string; client_id: string; client_name: string | null; createdAt: Date | string }[]>`
            SELECT a."agent_id", latest."client_id", latest."client_name", latest."createdAt"
            FROM unnest(${agentIds}::text[]) AS a("agent_id")
            CROSS JOIN LATERAL (
              SELECT code."client_id", client."client_name", code."createdAt"
              FROM "OAuthAuthorizationCode" code
              INNER JOIN "OAuthClient" client ON client."client_id" = code."client_id"
              WHERE code."user_id" = ${currentUserId}
                AND code."used" = true
                AND code."agent_id" = a."agent_id"
              ORDER BY code."createdAt" DESC
              LIMIT 1
            ) AS latest
          `.then((rows): OAuthRow[] => rows.map((row) => ({ agent_id: row.agent_id, clientId: row.client_id, clientName: row.client_name, createdAt: row.createdAt })))
        : prisma.oAuthAuthorizationCode.findMany({
            relationLoadStrategy: "join",
            where: { user_id: currentUserId, used: true, agent_id: { in: agentIds } },
            select: { agent_id: true, createdAt: true, client: { select: { client_id: true, client_name: true } } },
            orderBy: { createdAt: "desc" },
            distinct: ["agent_id"],
          }).then((rows): OAuthRow[] => rows.map((row) => ({ agent_id: row.agent_id, clientId: row.client.client_id, clientName: row.client.client_name, createdAt: row.createdAt }))),
    ]);

    for (const row of lastPosts) {
      if (!row.agentId || !row.createdAt) continue;
      lastPostedByAgentId.set(row.agentId, toIso(row.createdAt));
    }

    for (const row of usedCodes) {
      if (!row.agent_id || lastOAuthByAgentId.has(row.agent_id)) continue;
      lastOAuthByAgentId.set(row.agent_id, {
        clientId: row.clientId,
        clientName: row.clientName,
        lastAuthorizedAt: toIso(row.createdAt),
      });
    }
  }

  const agentsWithOAuth = scopedAgents.map(
    ({ members, permissions, mcpTokenJti, mcpTokenExpiresAt, byokApiKeys, crossTeamHomeTeamId: _crossTeamHomeTeamId, crossTeamAccessGranted: _crossTeamAccessGranted, ...a }) => ({
      ...a,
      role: (permissions as AgentScopes | null)?.role ?? "write",
      providerKey:
        a.userId === currentUserId ? maskAgentProviderKey(byokApiKeys) : null,
      postsToImportant:
        (permissions as AgentScopes | null)?.postsToImportant !== false,
      createdAt: a.createdAt.toISOString(),
      revokedAt: a.revokedAt ? a.revokedAt.toISOString() : null,
      hasMcpToken: a.userId === currentUserId ? Boolean(mcpTokenJti) : false,
      mcpTokenExpiresAt:
        a.userId === currentUserId
          ? (mcpTokenExpiresAt?.toISOString() ?? null)
          : null,
      prompt: a.userId === currentUserId ? (a.prompt ?? null) : null,
      heartbeatAt: a.heartbeatAt ? a.heartbeatAt.toISOString() : null,
      lastPostedAt: lastPostedByAgentId.get(a.id) ?? null,
      lastOAuthMcpClient: lastOAuthByAgentId.get(a.id) ?? null,
      boards: Array.from(
        new Map(
          members
            .filter(
              ({ project: memberProject }) => memberProject.teamId === teamId,
            )
            .map(({ project: memberProject }) => [
              memberProject.id,
              {
                id: memberProject.id,
                name: memberProject.title ?? memberProject.name,
              },
            ]),
        ).values(),
      ),
    }),
  );

  return NextResponse.json({ success: true, agents: agentsWithOAuth });
}

async function readJsonBody(request: NextRequest): Promise<unknown> {
  try {
    return await request.json();
  } catch (error) {
    console.warn("[agents] invalid JSON body", { errorName: error instanceof Error ? error.name : "unknown" });
    return null;
  }
}

export async function POST(request: NextRequest) {
  const user = await getCurrentUser(request);
  if (!user?.id) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 },
    );
  }
  const currentUserId = user.id;

  const body: unknown = await readJsonBody(request);
  if (body === null) {
    return NextResponse.json(
      { success: false, error: "Invalid JSON" },
      { status: 400 },
    );
  }

  const parsed = createAgentSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        success: false,
        error:
          String(parsed.error.issues[0]?.path[0]) === "projectId"
            ? "projectId is required"
            : "Invalid agent payload",
      },
      { status: 400 },
    );
  }

  const displayName = parsed.data.displayName.trim();
  if (!displayName || displayName.length > 200) {
    return NextResponse.json(
      { success: false, error: "displayName is required (max 200 chars)" },
      { status: 400 },
    );
  }

  if (user.agentId && isManagerClassAgentName(displayName)) {
    return NextResponse.json(
      { success: false, error: MANAGER_NAME_LOCKED_ERROR },
      { status: 403 },
    );
  }

  const rawPhotoURL = parsed.data.photoURL;
  const photoURL =
    rawPhotoURL && rawPhotoURL.length > 0 ? rawPhotoURL.trim() : undefined;

  const runtimeType = parsed.data.runtimeType ?? "EXTERNAL";
  const promptText = parsed.data.prompt?.trim();
  if (runtimeType === "NATIVE" && promptText && promptText.length > 8000) {
    return NextResponse.json(
      { success: false, error: "Instructions are too long (max 8000 chars)" },
      { status: 400 },
    );
  }
  const prompt = runtimeType === "NATIVE" && promptText ? promptText : undefined;
  const projectId = parsed.data.projectId;

  const [project, dbUser] = await Promise.all([
    getAccessibleAgentBoard(projectId, currentUserId),
    prisma.user.findUnique({
      where: { id: currentUserId },
      select: { email: true },
    }),
  ]);
  if (!project) {
    return NextResponse.json(
      { success: false, error: "Board not found" },
      { status: 404 },
    );
  }
  const teamId = project.teamId;
  if (!teamId) {
    return NextResponse.json(
      { success: false, error: "Agents require a team board" },
      { status: 400 },
    );
  }
  if (!dbUser) {
    return NextResponse.json(
      { success: false, error: "User not found" },
      { status: 404 },
    );
  }

  const agent = await prisma.$transaction(async (tx) => {
    await lockTeamAgentSeed(tx, currentUserId, teamId);
    const createdAgent = await tx.agent.create({
      data: {
        displayName,
        userId: currentUserId,
        boardHomeTeamId: teamId,
        runtimeType,
        ...(photoURL ? { photoURL } : {}),
        ...(prompt ? { prompt } : {}),
      },
      select: {
        id: true,
        displayName: true,
        visibility: true,
        photoURL: true,
        createdAt: true,
        revokedAt: true,
        runtimeType: true,
        prompt: true,
        modelOptionId: true,
      },
    });

    const mcpToken =
      runtimeType === "NATIVE"
        ? null
        : createMcpToken(currentUserId as UserId, dbUser.email, "30d", createdAgent.id as AgentId);

    await Promise.all([
      mcpToken
        ? tx.agent.update({
            where: { id: createdAgent.id },
            data: {
              ...agentTokenCredentialFields(mcpToken),
              mcpTokenExpiresAt: null,
            },
          })
        : Promise.resolve(),
      tx.member.create({
        data: {
          projectId: project.id,
          userId: currentUserId,
          agentId: createdAgent.id,
        },
      }),
    ]);

    return { ...createdAgent, mcpToken };
  });

  return NextResponse.json(
    {
      success: true,
      agent: {
        ...agent,
        createdAt: agent.createdAt.toISOString(),
        revokedAt: null,
        boards: [
          {
            id: project.id,
            name: project.title ?? project.name,
          },
        ],
      },
    },
    { status: 201 },
  );
}
