import { assertAgentBoardInviteScope, selfBoardAccessRefusal } from "@/lib/mcp/agents/delegatedAccess";
import { allowAgentSelfJoin, type SelfJoinReads } from "@/lib/mcp/agents/selfJoin";
import type { AgentId, ProjectId, UserId } from "@/lib/ids";
import type { AgentTokenTeamScope } from "@/lib/mcp/auth/types";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";
import { guardedWrite } from "@/lib/db/guardedWrite";
import prisma from "@/lib/prisma";
import type { Member, Prisma, User } from "@prisma/client";
import { canAttachAgentToTeam } from "./teamScope";
import {
  publicAgentSelect,
  type PublicAgent,
} from "@/lib/agents/publicAgent";
import { boardAgentVisibilityWhere } from "@/lib/agents/visibility";
import { crossTeamAgentsEnabled, ownerTeamWhere } from "@/lib/agents/crossTeam";
import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_10265_AGENT_SELF_JOIN_FLAG } from "@/lib/flags/definitions/htpr-10265-agent-self-join";

export async function getAccessibleAgentBoard(
  projectId: number,
  requestingUserId: number,
  actingAgentId?: string | null,
  teamScope?: AgentTokenTeamScope | null,
  database: { project: Pick<Prisma.TransactionClient["project"], "findFirst"> } = prisma,
) {
  return database.project.findFirst({
    where: {
      id: projectId,
      ...(teamScope != null ? { AND: [getProjectWhere(requestingUserId, actingAgentId, teamScope)] } : {}),
      status: "Normal",
      OR: [
        { ownerId: requestingUserId },
        {
          members: {
            some: {
              userId: requestingUserId,
              agentId: null,
            },
          },
        },
      ],
    },
    select: {
      id: true,
      name: true,
      ownerId: true,
      teamId: true,
      title: true,
    },
  });
}

export type BoardAgentMemberRow = Member & {
  agent: PublicAgent;
  user: User;
};

export async function getBoardAgentMembers(
  projectId: number,
  requestingUserId: number,
): Promise<BoardAgentMemberRow[]> {
  const rows = await prisma.member.findMany({
    relationLoadStrategy: "join",
    where: {
      projectId,
      agentId: { not: null },
      agent: {
        revokedAt: null,
        archivedAt: null,
        ...boardAgentVisibilityWhere(requestingUserId as UserId),
      },
    },
    include: {
      agent: { select: publicAgentSelect },
      user: true,
    },
  });
  return rows.filter((r): r is BoardAgentMemberRow => r.agent != null);
}

export async function getHumanBoardMembers(projectId: number) {
  return prisma.member.findMany({
    relationLoadStrategy: "join",
    where: {
      projectId,
      agentId: null,
    },
    include: {
      user: true,
    },
  });
}

export async function getAgentTeamIds(agentIds: string[]) {
  if (agentIds.length === 0) return new Map<string, string>();

  const memberships = await prisma.member.findMany({
    relationLoadStrategy: "join",
    where: { agentId: { in: agentIds } },
    orderBy: { id: "asc" },
    select: {
      agentId: true,
      project: { select: { teamId: true } },
    },
  });
  const teamIdByAgentId = new Map<string, string>();

  for (const membership of memberships) {
    if (
      membership.agentId &&
      membership.project.teamId &&
      !teamIdByAgentId.has(membership.agentId)
    ) {
      teamIdByAgentId.set(membership.agentId, membership.project.teamId);
    }
  }

  return teamIdByAgentId;
}

export async function isAgentOnBoard(
  projectId: number,
  agentId: string
): Promise<boolean> {
  const row = await prisma.member.findFirst({
    where: {
      projectId,
      agentId,
      agent: { revokedAt: null },
    },
    select: { id: true },
  });
  return row != null;
}

export type AddAgentToBoardResult =
  | { ok: true; member: BoardAgentMemberRow }
  | { ok: false; status: number; message: string };

type AddAgentToBoardClient = Prisma.TransactionClient & SelfJoinReads;

type AddAgentToBoardDatabase = {
  $transaction<T>(
    run: (tx: AddAgentToBoardClient) => Promise<T>,
    options: { isolationLevel: "Serializable" },
  ): Promise<T>;
};

class AgentSelfJoinRefused extends Error {
  constructor() {
    super("Agent self-join refused");
  }
}

async function addAgentToBoardTransaction(
  database: Prisma.TransactionClient,
  projectId: number,
  agentId: string,
  requestingUserId: number,
  actingAgentId?: string | null,
  selfJoin = false,
): Promise<AddAgentToBoardResult> {
  const [enabled, project] = await Promise.all([
    crossTeamAgentsEnabled(requestingUserId),
    database.project.findFirst({
      where: { id: projectId, status: "Normal" },
      select: { id: true, ownerId: true, teamId: true },
    }),
  ]);
  if (!project) {
    return { ok: false, status: 404, message: "Project not found" };
  }

  const readHumanAccess = async () =>
    project.ownerId === requestingUserId ||
    (await database.member.findFirst({
      where: {
        projectId,
        userId: requestingUserId,
        agentId: null,
      },
      select: { id: true },
    })) != null;

  const readAgent = async () => database.agent.findFirst({
    where: {
      id: agentId,
      userId: requestingUserId,
      revokedAt: null,
      ...(enabled ? { archivedAt: null } : {}),
    },
    select: {
      id: true,
      userId: true,
      archivedAt: true,
      crossTeamHomeTeamId: true,
      crossTeamAccessGranted: true,
      boardHomeTeamId: true,
      credentialTeamId: true,
      credentialTeamAccessBinding: true,
      devicePairingId: true,
      issuedDevicePairing: { select: { id: true } },
      members: {
        orderBy: { id: "asc" },
        select: { project: { select: { teamId: true } } },
      },
    },
  });
  const [accessResult, agentResult] = await Promise.allSettled([readHumanAccess(), readAgent()]);
  if (accessResult.status === "rejected") throw accessResult.reason;
  if (!accessResult.value) {
    return {
      ok: false,
      status: 403,
      message: "You do not have permission to add agents to this board",
    };
  }

  if (agentResult.status === "rejected") throw agentResult.reason;
  const agent = agentResult.value;
  if (!agent) {
    return {
      ok: false,
      status: 403,
      message: "Agent not found or you do not own this agent",
    };
  }

  if (!project.teamId) {
    return {
      ok: false,
      status: 400,
      message: "Agents can only be added to boards that belong to a team",
    };
  }

  const homeTeamId = agent.crossTeamHomeTeamId ?? agent.boardHomeTeamId ??
    agent.members.find(({ project }) => project.teamId)?.project.teamId ?? project.teamId;
  const belongsToTargetTeam = agent.crossTeamAccessGranted
    ? project.teamId === agent.crossTeamHomeTeamId
    : canAttachAgentToTeam(
        agent.members.map(({ project }) => project.teamId),
        project.teamId,
      );
  let unpinnedDeviceAgent = false;
  unpinnedDeviceAgent = Boolean(agent.devicePairingId || agent.issuedDevicePairing) &&
    (await isFeatureEnabled(HTPR_10265_AGENT_SELF_JOIN_FLAG, requestingUserId));
  if (
    (!unpinnedDeviceAgent &&
      agent.credentialTeamId &&
      agent.credentialTeamId !== project.teamId) ||
    (agent.credentialTeamAccessBinding && !agent.credentialTeamId) ||
    (!enabled && !belongsToTargetTeam)
  ) {
    return { ok: false, status: 403, message: "This agent belongs to another team" };
  }
  const needsOwnerTeamBoard = enabled || agent.crossTeamAccessGranted;
  const [ownerTeamBoardResult, existingResult] = await Promise.allSettled([
    needsOwnerTeamBoard
      ? (async () => database.project.findFirst({
          where: { id: projectId, status: "Normal", team: ownerTeamWhere(requestingUserId as UserId) },
          select: { id: true },
        }))()
      : Promise.resolve(null),
    selfJoin
      ? (async () => database.member.findFirst({
          where: { projectId, agentId },
          include: { agent: { select: publicAgentSelect }, user: true },
        }))()
      : (async () => database.member.findFirst({
          where: { projectId, agentId },
          select: { id: true },
        }))(),
  ]);
  if (ownerTeamBoardResult.status === "rejected") throw ownerTeamBoardResult.reason;
  if (needsOwnerTeamBoard && (!ownerTeamBoardResult.value || agent.archivedAt)) {
    return { ok: false, status: 403, message: "You do not have permission to add this agent to this team" };
  }
  if (existingResult.status === "rejected") throw existingResult.reason;
  if (selfJoin) {
    const existing = existingResult.value as BoardAgentMemberRow | null;
    if (existing?.agent) {
      return { ok: true, member: existing };
    }
  } else if (existingResult.value) {
    return { ok: false, status: 400, message: "Agent is already on this board" };
  }

  if (actingAgentId) {
    await assertAgentBoardInviteScope(database.member, projectId as ProjectId, requestingUserId as UserId, actingAgentId as AgentId);
  }
  const expandsTeams = homeTeamId !== project.teamId || !belongsToTargetTeam;
  const markExpanded = !agent.crossTeamHomeTeamId && expandsTeams;
  const grantCrossTeamAccess = enabled && expandsTeams && !agent.crossTeamAccessGranted;
  const needsAgentUpdate = !agent.boardHomeTeamId || markExpanded || grantCrossTeamAccess;
  const [agentUpdateResult, memberResult] = await Promise.allSettled([
    needsAgentUpdate
      ? (async () => database.agent.update({
          where: { id: agent.id },
          data: {
            ...(!agent.boardHomeTeamId ? { boardHomeTeamId: homeTeamId } : {}),
            ...(markExpanded ? { crossTeamHomeTeamId: homeTeamId } : {}),
            ...(grantCrossTeamAccess ? { crossTeamAccessGranted: true } : {}),
          },
        }))()
      : Promise.resolve(null),
    (async () => database.member.create({
      data: { projectId, userId: agent.userId, agentId: agent.id },
      include: { agent: { select: publicAgentSelect }, user: true },
    }))(),
  ]);
  if (agentUpdateResult.status === "rejected") throw agentUpdateResult.reason;
  if (memberResult.status === "rejected") throw memberResult.reason;
  const member = memberResult.value;

  if (!member.agent) {
    return { ok: false, status: 500, message: "Failed to add agent to board" };
  }

  return { ok: true, member: member as BoardAgentMemberRow };
}

export async function addAgentToBoard(
  projectId: number,
  agentId: string,
  requestingUserId: number,
  actingAgentId?: string | null,
  database?: Prisma.TransactionClient,
): Promise<AddAgentToBoardResult> {
  if (database) {
    return addAgentToBoardTransaction(database, projectId, agentId, requestingUserId, actingAgentId);
  }
  return addAgentToBoardSaving(projectId, agentId, requestingUserId, actingAgentId, false);
}

export async function addAgentToBoardAsSelf(
  projectId: number,
  agentId: string,
  requestingUserId: number,
): Promise<AddAgentToBoardResult> {
  return addAgentToBoardSaving(projectId, agentId, requestingUserId, null, true);
}

async function addAgentToBoardSaving(
  projectId: number,
  agentId: string,
  requestingUserId: number,
  actingAgentId: string | null | undefined,
  selfJoin: boolean,
): Promise<AddAgentToBoardResult> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await guardedWrite(
        prisma as unknown as AddAgentToBoardDatabase,
        async (tx) => {
          if (!selfJoin) return;
          const decision = await allowAgentSelfJoin(tx, requestingUserId as UserId, agentId as AgentId, [projectId as ProjectId]);
          if (!decision.ok) throw new AgentSelfJoinRefused();
        },
        (tx) => addAgentToBoardTransaction(tx, projectId, agentId, requestingUserId, actingAgentId, selfJoin),
        { isolationLevel: "Serializable" },
      );
    } catch (error) {
      if (error instanceof AgentSelfJoinRefused) {
        return { ok: false, status: 403, message: selfBoardAccessRefusal(projectId as ProjectId, agentId as AgentId) };
      }
      const serializationConflict =
        typeof error === "object" && error !== null &&
        "code" in error && error.code === "P2034";
      if (attempt >= 2 || !serializationConflict) throw error;
    }
  }
}

export type RemoveAgentFromBoardResult =
  | { ok: true }
  | { ok: false; status: number; message: string };

type RemoveAgentDatabase = Pick<
  Prisma.TransactionClient,
  "project" | "member" | "taskLease" | "agent"
>;

async function removeAgentFromBoardTransaction(
  database: RemoveAgentDatabase,
  projectId: number,
  agentId: string,
  requestingUserId: number,
): Promise<RemoveAgentFromBoardResult> {
  const project = await database.project.findFirst({
    where: { id: projectId, status: "Normal" },
    select: { id: true, ownerId: true },
  });
  if (!project) {
    return { ok: false, status: 404, message: "Project not found" };
  }

  const hasHumanAccess =
    project.ownerId === requestingUserId ||
    (await database.member.findFirst({
      where: { projectId, userId: requestingUserId, agentId: null },
    })) != null;
  if (!hasHumanAccess) {
    return {
      ok: false,
      status: 403,
      message: "You do not have permission to remove agents from this board",
    };
  }

  const member = await database.member.findFirst({
    where: { projectId, agentId },
    include: { agent: { select: {
      userId: true,
      boardHomeTeamId: true,
      crossTeamHomeTeamId: true,
      members: {
        orderBy: { id: "asc" },
        select: { project: { select: { teamId: true } } },
      },
    } } },
  });
  if (!member) {
    return {
      ok: false,
      status: 404,
      message: "Agent is not a member of this board",
    };
  }
  if (
    member.agent?.userId !== requestingUserId &&
    project.ownerId !== requestingUserId
  ) {
    return {
      ok: false,
      status: 403,
      message: "You can only remove your own agents from this board",
    };
  }

  const activeLease = await database.taskLease.findFirst({
    where: { agentId, expiresAt: { gt: new Date() }, task: { projectId } },
    select: {
      task: { select: { ticketNumber: true, uniqueIndex: true } },
    },
  });
  if (activeLease) {
    const ticket =
      activeLease.task.ticketNumber ?? `task ${activeLease.task.uniqueIndex}`;
    return {
      ok: false,
      status: 409,
      message: `Agent is working ${ticket} on this board. Hand off or wait for it to finish, then remove.`,
    };
  }

  if (member.agent && !member.agent.boardHomeTeamId) {
    const homeTeamId = member.agent.crossTeamHomeTeamId ??
      member.agent.members.find(({ project }) => project.teamId)?.project.teamId;
    if (homeTeamId) {
      await database.agent.update({
        where: { id: agentId },
        data: { boardHomeTeamId: homeTeamId },
      });
    }
  }
  await database.member.delete({ where: { id: member.id } });
  return { ok: true };
}

export async function removeAgentFromBoard(
  projectId: number,
  agentId: string,
  requestingUserId: number,
): Promise<RemoveAgentFromBoardResult> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await prisma.$transaction(
        (tx) =>
          removeAgentFromBoardTransaction(
            tx,
            projectId,
            agentId,
            requestingUserId,
          ),
        { isolationLevel: "Serializable" },
      );
    } catch (error) {
      const serializationConflict =
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "P2034";
      if (attempt >= 2 || !serializationConflict) throw error;
    }
  }
}

export async function getBoardAgentIds(
  projectId: number,
  requestingUserId: number,
): Promise<string[]> {
  const rows = await getBoardAgentMembers(projectId, requestingUserId);
  return rows.map((r) => r.agent.id);
}
