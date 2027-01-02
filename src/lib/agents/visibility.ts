import type { Agent, Member, Prisma, User } from "@prisma/client";
import prisma from "@/lib/prisma";
import type { AgentId, ProjectId, UserId } from "@/lib/ids";

export const AGENT_VISIBILITIES = ["PRIVATE", "TEAM"] as const;
export type AgentVisibility = (typeof AGENT_VISIBILITIES)[number];

export const TEAM_VISIBILITY_OWNER_PLAN_WARNING = "team-uses-owner-plan";

export function isAgentVisibility(value: unknown): value is AgentVisibility {
  return AGENT_VISIBILITIES.includes(value as AgentVisibility);
}

export function isVisibilityOnlyBody(
  body: Record<string, unknown>,
): body is Record<string, unknown> & { visibility: AgentVisibility } {
  const supplied = Object.values(body).filter((value) => value !== undefined);
  return supplied.length === 1 && isAgentVisibility(body.visibility);
}

export function isAgentVisibleToUser(
  agent: {
    userId: Agent["userId"];
    visibility: AgentVisibility;
    members: readonly { projectId?: Member["projectId"] }[];
  },
  userId: UserId,
  projectId?: ProjectId,
): boolean {
  return (
    agent.userId === userId ||
    (agent.visibility === "TEAM" &&
      agent.members.some(
        (membership) =>
          projectId === undefined || membership.projectId === projectId,
      ))
  );
}

export function accessibleAgentMembershipWhere(
  userId: UserId,
  projectId?: ProjectId,
): Prisma.MemberWhereInput {
  return {
    project: {
      ...(projectId === undefined ? {} : { id: projectId }),
      status: "Normal",
      OR: [
        { ownerId: userId },
        { members: { some: { userId, agentId: null } } },
      ],
    },
  };
}

export function boardAgentVisibilityWhere(
  userId: UserId,
): Prisma.AgentWhereInput {
  return { OR: [{ userId }, { visibility: "TEAM" }] };
}

export function accessibleAgentWhere(userId: User["id"]): Prisma.AgentWhereInput {
  return {
    OR: [
      { userId },
      {
        visibility: "TEAM",
        members: { some: accessibleAgentMembershipWhere(userId as UserId) },
      },
    ],
  };
}

function isSerializationConflict(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "P2034"
  );
}

async function serializableAgentChange<T>(
  operation: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await prisma.$transaction(operation, {
        isolationLevel: "Serializable",
      });
    } catch (error) {
      if (attempt >= 2 || !isSerializationConflict(error)) throw error;
    }
  }
}

export async function setOwnedAgentVisibility(
  agentId: AgentId,
  userId: UserId,
  visibility: AgentVisibility,
  scopeWhere: Prisma.AgentWhereInput = {},
) {
  return serializableAgentChange((tx) =>
    setOwnedAgentVisibilityInTransaction(
      tx,
      agentId,
      userId,
      visibility,
      scopeWhere,
    ),
  );
}

export async function setOwnedAgentVisibilityInTransaction(
  tx: Prisma.TransactionClient,
  agentId: AgentId,
  userId: UserId,
  visibility: AgentVisibility,
  scopeWhere: Prisma.AgentWhereInput = {},
) {
  const agent = await tx.agent.findFirst({
    where: { id: agentId, userId, ...scopeWhere },
    select: { id: true, runtimeType: true },
  });
  if (!agent) {
    return { ok: false as const, status: 404, error: "Agent does not exist" };
  }

  let warning: typeof TEAM_VISIBILITY_OWNER_PLAN_WARNING | undefined;
  if (visibility === "TEAM" && agent.runtimeType === "NATIVE") {
    const enabledKey = await tx.agentByokApiKey.findFirst({
      where: { agentId, enabled: true, ciphertext: { not: null } },
      select: { id: true },
    });
    if (!enabledKey) {
      warning = TEAM_VISIBILITY_OWNER_PLAN_WARNING;
    }
  }

  const updated = await tx.agent.updateMany({
    where: { id: agentId, userId, ...scopeWhere },
    data: { visibility },
  });
  if (visibility === "PRIVATE") {
    await tx.$executeRawUnsafe(`UPDATE "Comment" SET activity = jsonb_set(jsonb_set(activity, '{data,waitingOnPrivate}', 'true'::jsonb, true), '{data,waitingOnAgentOwnerId}', to_jsonb($2::int), true) WHERE activity->>'type' = 'TaskWaitingOn' AND activity #>> '{data,waitingOnAgentId}' = $1`, agentId, userId);
    await tx.$executeRawUnsafe(`DELETE FROM "Task_Summary" WHERE "taskId" IN (SELECT "taskId" FROM "Comment" WHERE activity->>'type' = 'TaskWaitingOn' AND activity #>> '{data,waitingOnAgentId}' = $1)`, agentId);
  } else {
    await tx.$executeRawUnsafe(`UPDATE "Comment" SET activity = (activity #- '{data,waitingOnPrivate}') #- '{data,waitingOnAgentOwnerId}' WHERE activity->>'type' = 'TaskWaitingOn' AND activity #>> '{data,waitingOnAgentId}' = $1`, agentId);
  }
  if (updated.count !== 1) {
    return { ok: false as const, status: 404, error: "Agent does not exist" };
  }
  return {
    ok: true as const,
    visibility,
    ...(warning ? { warning } : {}),
  };
}

export async function upsertOwnedAgentProviderKey(input: {
  agentId: AgentId;
  userId: UserId;
  provider: string;
  ciphertext: string;
  enabled: boolean;
}) {
  return serializableAgentChange((tx) =>
    upsertOwnedAgentProviderKeyInTransaction(tx, input),
  );
}

export async function upsertOwnedAgentProviderKeyInTransaction(
  tx: Prisma.TransactionClient,
  input: {
    agentId: AgentId;
    userId: UserId;
    provider: string;
    ciphertext: string;
    enabled: boolean;
  },
) {
  const agent = await tx.agent.findFirst({
    where: { id: input.agentId, userId: input.userId },
    select: { id: true, visibility: true },
  });
  if (!agent) {
    return { ok: false as const, status: 404, error: "Agent does not exist" };
  }

  await tx.agentByokApiKey.upsert({
    where: {
      agentId_provider: {
        agentId: input.agentId,
        provider: input.provider,
      },
    },
    create: {
      agentId: input.agentId,
      provider: input.provider,
      ciphertext: input.ciphertext,
      enabled: input.enabled,
    },
    update: { ciphertext: input.ciphertext, enabled: input.enabled },
    select: { id: true },
  });

  let visibility = agent.visibility;
  if (!input.enabled && visibility === "TEAM") {
    const enabledKey = await tx.agentByokApiKey.findFirst({
      where: {
        agentId: input.agentId,
        enabled: true,
        ciphertext: { not: null },
      },
      select: { id: true },
    });
    if (!enabledKey) {
      visibility = "PRIVATE";
      await tx.agent.update({
        where: { id: input.agentId },
        data: { visibility },
        select: { id: true },
      });
    }
  }

  return {
    ok: true as const,
    visibility,
    visibilityChanged: visibility !== agent.visibility,
  };
}

export async function deleteOwnedAgentProviderKey(input: {
  agentId: AgentId;
  userId: UserId;
  provider: string;
}) {
  return serializableAgentChange((tx) =>
    deleteOwnedAgentProviderKeyInTransaction(tx, input),
  );
}

export async function deleteOwnedAgentProviderKeyInTransaction(
  tx: Prisma.TransactionClient,
  input: { agentId: AgentId; userId: UserId; provider: string },
) {
  const agent = await tx.agent.findFirst({
    where: { id: input.agentId, userId: input.userId },
    select: { id: true, visibility: true },
  });
  if (!agent) {
    return { ok: false as const, status: 404, error: "Agent does not exist" };
  }

  await tx.agentByokApiKey.deleteMany({
    where: { agentId: input.agentId, provider: input.provider },
  });

  let visibility = agent.visibility;
  if (visibility === "TEAM") {
    const enabledKey = await tx.agentByokApiKey.findFirst({
      where: {
        agentId: input.agentId,
        enabled: true,
        ciphertext: { not: null },
      },
      select: { id: true },
    });
    if (!enabledKey) {
      visibility = "PRIVATE";
      await tx.agent.update({
        where: { id: input.agentId },
        data: { visibility },
        select: { id: true },
      });
    }
  }

  return {
    ok: true as const,
    visibility,
    visibilityChanged: visibility !== agent.visibility,
  };
}
