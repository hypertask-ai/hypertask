import { lockAgentMutationFence, lockTaskTeamScope } from "@/lib/mcp/tasks/agentMutationFence";
import type { AgentTokenTeamScope } from '@/lib/mcp/auth/types';
import { agentScopeEnforced, recordAgentBoardScopeMiss } from "@/lib/auth/agentScope";
import { chatContentScopeWhere } from "@/lib/agents/chatContentScope";
import { sharedTeamAgentChatWhere } from "@/lib/agents/teamChat";
import crypto from "crypto";
import {
  AgentRunActivityType,
  Status,
  type AgentRun,
  type AgentRunActivity,
  type AgentRunStatus,
  type Prisma,
} from "@prisma/client";
import type { NextRequest } from "next/server";
import { getSessionUser, type SessionUser } from "@/lib/auth/getSessionUser";
import {
  persistAgentRunStoppedWebhook,
  persistAgentWebhookEvent,
  publishAgentWebhookDeliveries,
} from "@/lib/agentWebhooks/outbox";
import { refreshBoardForAgentRun } from "@/lib/agentStatus/boardRefresh";
import { broadcastChatSession } from "@/lib/agents/chatBroadcast";
import { validateMcpAuth } from "@/lib/mcp/auth";
import prisma from "@/lib/prisma";
import {
  AGENT_RUN_STALE_AFTER_MS,
  AgentRunActivityConflictError,
  AgentRunActivityInputError,
  AgentRunNotActiveError,
  AgentRunSelectionConflictError,
  NONTERMINAL_AGENT_RUN_STATUSES,
  agentRunActivityMatchesInput,
  serializeAgentRun,
  serializeAgentRunActivity,
  storedAgentRunActivityOptions,
  type AgentRunActivityInput,
  type AgentRunContext,
  type RuntimeAgentRunInput,
} from "./model";
import {
  persistAgentRunActivity,
  persistAgentRunSelection,
  type AgentRunActivityPersistenceInput,
  type AgentRunSelectionPersistenceInput,
} from "./persistence";
import { toStoredHtml } from "@/utils/helperFunctions/toStoredHtml";
import { projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes";
import {
  AGENT_CHAT_EVENT,
  broadcast,
  broadcastTaskComment,
  userChannel,
} from "@/lib/realtime/server";

export {
  readAgentChatTurn,
  stopAgentChatTurn,
  sweepExpiredAgentChatTurns,
} from "./chatTurn";

export type AgentRunPrincipal = {
  userId: number;
  agentId: string | null;
  teamScope?: AgentTokenTeamScope | null;
  displayName: string;
  source: "agent" | "browser";
  credentialSource?: SessionUser["source"];
  sdk?: "typescript";
};

const AGENT_RUN_ACTIVITY_LIST_LIMIT = 500;

export async function authenticateAgentRunRequest(
  request: NextRequest,
): Promise<AgentRunPrincipal | null> {
  const sdk =
    request.headers.get("X-Hypertask-Agent-SDK") === "typescript"
      ? ("typescript" as const)
      : undefined;
  const session = await getSessionUser(request.headers);
  if (request.headers.has("Authorization") && session?.source !== "cli-bearer") {
    const context = await validateMcpAuth(request);
    if (!context?.agentId) return null;
    return {
      userId: context.user.id,
      agentId: context.agentId,
      teamScope: context.teamScope,
      displayName: context.user.displayName?.trim() || "Hypertask agent",
      source: "agent",
      ...(sdk ? { sdk } : {}),
    };
  }

  if (!session) return null;
  const user = await prisma.user.findUnique({
    where: { id: session.userId },
    select: { id: true, displayName: true },
  });
  if (!user) return null;
  return {
    userId: user.id,
    agentId: null,
    displayName: user.displayName?.trim() || "Hypertask user",
    source: "browser",
    credentialSource: session.source,
    ...(sdk ? { sdk } : {}),
  };
}

export function browserMutationIsSameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  const requestOrigin = new URL(request.nextUrl.origin);
  requestOrigin.host = request.headers.get("host") ?? requestOrigin.host;
  return origin === requestOrigin.origin;
}

async function accessibleRunWhere(principal: AgentRunPrincipal, id: string, db: Pick<Prisma.TransactionClient, "project" | "task"> = prisma): Promise<Prisma.AgentRunWhereInput> {
  return {
    id,
    ...(principal.agentId
      ? {
          agentId: principal.agentId,
          ...(principal.teamScope != null || agentScopeEnforced() ? { OR: [
            { taskId: null, ...(principal.teamScope != null ? { chatSession: await chatContentScopeWhere(principal, db) } : {}) },
            { task: { project: projectContentAccessWhere(principal.userId, principal.agentId, principal.teamScope) } },
          ] } : {}),
        }
      : { agent: { userId: principal.userId } }),
  };
}

function sharedTeamAgentChatRunWhere(principal: AgentRunPrincipal, id: string) {
  if (principal.agentId || principal.source !== "browser") return null;
  return {
    id,
    chatSessionId: { not: null },
    chatSession: sharedTeamAgentChatWhere(principal.userId),
  } satisfies Prisma.AgentRunWhereInput;
}

async function findAccessibleRun<T>(
  principal: AgentRunPrincipal,
  id: string,
  db: Pick<Prisma.TransactionClient, "project" | "task">,
  find: (where: Prisma.AgentRunWhereInput) => Promise<T | null>,
) {
  const owned = await find(await accessibleRunWhere(principal, id, db));
  if (owned) return owned;
  const shared = sharedTeamAgentChatRunWhere(principal, id);
  return shared ? find(shared) : null;
}

export async function createRuntimeAgentRun(
  principal: AgentRunPrincipal,
  input: RuntimeAgentRunInput,
  now = new Date(),
) {
  if (!principal.agentId) return null;
  const agentId = principal.agentId;
  const result = await prisma.$transaction(async (tx) => {
    await lockAgentMutationFence(tx, input.taskId);
    await lockTaskTeamScope(tx, input.taskId, principal.userId, principal.agentId, principal.teamScope);
    const task = await tx.task.findFirst({
      where: {
        id: input.taskId,
        status: { not: Status.Deleted },
        project: {
          ...projectContentAccessWhere(principal.userId, principal.agentId, principal.teamScope),
          status: { not: Status.Deleted },
        },
      },
      select: { id: true, projectId: true },
    });
    if (!task) return null;

    const context = { taskId: task.id, chatSessionId: null };
    const data = {
      id: crypto.randomUUID(),
      agentId,
      ...context,
      trigger: "RUNTIME" as const,
      title: input.title,
      status: "ACTIVE" as const,
      createdAt: now,
      lastActivityAt: now,
    };
    let inserted = await tx.agentRun.createMany({
      data: [data],
      skipDuplicates: true,
    });
    if (inserted.count === 0) {
      const reactivated = await tx.agentRun.updateMany({
        where: {
          agentId,
          ...context,
          status: { in: NONTERMINAL_AGENT_RUN_STATUSES },
        },
        data: {
          status: "ACTIVE",
          lastActivityAt: now,
          ...(input.title ? { title: input.title } : {}),
        },
      });
      if (reactivated.count === 0) {
        inserted = await tx.agentRun.createMany({
          data: [data],
          skipDuplicates: true,
        });
        if (inserted.count === 0) {
          throw new Error("Agent run changed while opening the runtime run");
        }
      }
    }

    const run = await tx.agentRun.findFirst({
      where: {
        agentId,
        ...context,
        status: { in: NONTERMINAL_AGENT_RUN_STATUSES },
      },
    });
    return run ? { run: serializeAgentRun(run), taskId: task.id, projectId: task.projectId } : null;
  });

  if (result) {
    void broadcastTaskComment(result.taskId, {
      originUserId: principal.userId,
    }).catch((error) =>
      console.warn("[agent-run] runtime run task broadcast failed", error),
    );
    void broadcast(userChannel(principal.userId), AGENT_CHAT_EVENT, {
      agentId,
    }).catch((error) =>
      console.warn("[agent-run] runtime run agent broadcast failed", error),
    );
    void refreshBoardForAgentRun(result.projectId, principal.userId, { lifecycle: true }).catch(
      (error) => console.warn("[agent-run] runtime run board broadcast failed", error),
    );
  }
  return result?.run ?? null;
}

export async function readAgentRun(
  principal: AgentRunPrincipal,
  id: string,
  now = new Date(),
) {
  return prisma.$transaction(async (tx) => {
    const findRun = (where: Prisma.AgentRunWhereInput) => tx.agentRun.findFirst({ where });
    let run = await findAccessibleRun(principal, id, tx, findRun);
    if (!run) return null;

    const staleBefore = new Date(now.getTime() - AGENT_RUN_STALE_AFTER_MS);
    if (run.status === "ACTIVE" && run.lastActivityAt <= staleBefore) {
      const stale = await tx.agentRun.updateMany({
        where: {
          id: run.id,
          status: "ACTIVE",
          lastActivityAt: run.lastActivityAt,
        },
        data: { status: "STALE" },
      });
      if (stale.count === 1) {
        run = { ...run, status: "STALE" };
      } else {
        run = await findAccessibleRun(principal, id, tx, findRun);
        if (!run) return null;
      }
    }
    return serializeAgentRun(run);
  });
}

type RunWithContext = AgentRun & {
  task: {
    id: number;
    projectId: number;
    ticketNumber: string | null;
    title: string;
  } | null;
};

export async function stopAgentRun(
  principal: AgentRunPrincipal,
  id: string,
  now = new Date(),
  finalStatus: Extract<AgentRunStatus, "DONE" | "STOPPED"> = "STOPPED",
) {
  const result = await prisma.$transaction(async (tx) => {
    const findRun = (where: Prisma.AgentRunWhereInput) => tx.agentRun.findFirst({
      where,
      include: {
        task: {
          select: {
            id: true,
            projectId: true,
            ticketNumber: true,
            title: true,
          },
        },
      },
    });
    const run = (await findAccessibleRun(principal, id, tx, findRun)) as RunWithContext | null;
    if (!run) return null;
    if (run.taskId != null) await lockTaskTeamScope(tx, run.taskId, principal.userId, principal.agentId, principal.teamScope);
    else if (principal.teamScope != null) {
      await tx.$queryRaw`SELECT id FROM "ChatSession" WHERE id = ${run.chatSessionId} FOR UPDATE`;
      if (!await tx.chatSession.findFirst({ where: { id: run.chatSessionId!, ...await chatContentScopeWhere(principal, tx) }, select: { id: true } })) return null;
    }
    if (!NONTERMINAL_AGENT_RUN_STATUSES.includes(run.status)) {
      return { run: serializeAgentRun(run), deliveryIds: [] as string[] };
    }

    const stoppedById = principal.source === "browser" ? principal.userId : null;
    const stopped = await tx.agentRun.updateMany({
      where: {
        id: run.id,
        status: { in: NONTERMINAL_AGENT_RUN_STATUSES },
      },
      data: {
        status: finalStatus,
        stoppedById,
        lastActivityAt: now,
      },
    });
    if (stopped.count === 0) {
      const current = await findAccessibleRun(principal, id, tx, findRun);
      return current
        ? { run: serializeAgentRun(current), deliveryIds: [] as string[] }
        : null;
    }

    const stoppedRun = {
      ...run,
      status: finalStatus,
      stoppedById,
      lastActivityAt: now,
    };
    const deliveryId = await persistAgentRunStoppedWebhook(tx, {
      agentId: run.agentId,
      projectId: run.task?.projectId ?? null,
      taskId: run.taskId,
      ticketNumber: run.task?.ticketNumber ?? null,
      taskTitle: run.task?.title ?? null,
      actor: {
        userId: principal.userId,
        agentId: principal.agentId,
        displayName: principal.displayName,
      },
      runId: run.id,
      run: serializeAgentRun(stoppedRun),
    });
    return {
      run: serializeAgentRun(stoppedRun),
      deliveryIds: deliveryId ? [deliveryId] : [],
      stoppedProjectId: run.task?.projectId ?? null,
    };
  });

  if (result) await publishAgentWebhookDeliveries(result.deliveryIds);
  if (result && "stoppedProjectId" in result && result.stoppedProjectId != null) {
    void refreshBoardForAgentRun(result.stoppedProjectId, principal.userId, { lifecycle: true }).catch(
      (error) => console.warn("[agent-run] stopped run board broadcast failed", error),
    );
  }
  return result?.run ?? null;
}


type ActivityRunWithContext = AgentRun & {
  agent: {
    user: {
      id: number;
      email: string;
      displayName: string | null;
      photoURL: string | null;
    };
  };
  task: {
    id: number;
    userId: number;
    projectId: number;
  } | null;
  chatSession: {
    id: string;
    userId: number;
  } | null;
};

function activityRunContext(run: ActivityRunWithContext): AgentRunContext {
  if (run.taskId !== null && run.chatSessionId === null) {
    return { taskId: run.taskId, chatSessionId: null };
  }
  if (run.taskId === null && run.chatSessionId !== null) {
    return { taskId: null, chatSessionId: run.chatSessionId };
  }
  throw new Error("Agent run has invalid context");
}

async function findActivityRun(
  principal: AgentRunPrincipal,
  id: string,
): Promise<ActivityRunWithContext | null> {
  const findRun = (where: Prisma.AgentRunWhereInput) => prisma.agentRun.findFirst({
    where,
    include: {
      agent: {
        select: {
          user: {
            select: { id: true, email: true, displayName: true, photoURL: true },
          },
        },
      },
      task: { select: { id: true, userId: true, projectId: true } },
      chatSession: { select: { id: true, userId: true } },
    },
  });
  return findAccessibleRun(principal, id, prisma, findRun) as Promise<ActivityRunWithContext | null>;
}

function isUniqueConstraintError(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "P2002",
  );
}

async function findIdempotentActivity(
  runId: string,
  idempotencyKey: string,
): Promise<AgentRunActivity | null> {
  return prisma.agentRunActivity.findUnique({
    where: { runId_idempotencyKey: { runId, idempotencyKey } },
  });
}

async function replayCreatedActivity(
  run: ActivityRunWithContext,
  principal: AgentRunPrincipal,
  activity: AgentRunActivity,
  input: AgentRunActivityInput,
) {
  if (principal.teamScope != null && !await findActivityRun(principal, run.id)) return null;
  if (!agentRunActivityMatchesInput(activity, input)) {
    throw new AgentRunActivityConflictError(
      "Idempotency-Key was already used with different activity data",
    );
  }
  if (input.type === "RESPONSE" && run.chatSession && input.replyToMessageId) {
    const reply = await prisma.chatMessage.findUnique({ where: { replyToMessageId: input.replyToMessageId } });
    if (reply?.sessionId !== run.chatSession.id || reply.content !== input.text || !reply.isDelivered || reply.createdAt.getTime() !== activity.createdAt.getTime()) throw new AgentRunActivityConflictError("Idempotency-Key was already used for another chat turn");
  }
  if (input.type === "RESPONSE" && run.task && activity.responseCommentId) {
    const { createCommentService } = await import(
      "@/utils/controllers/comments/createCommentService",
    );
    await createCommentService({
      text: toStoredHtml(activity.text),
      creatorId: run.agent.user.id,
      taskId: run.task.id,
      ownerId: run.task.userId,
      currentUser: run.agent.user,
      agentId: run.agentId,
      accessUserId: principal.userId,
      teamScope: principal.teamScope,
      agentRunReplayComment: {
        id: activity.responseCommentId,
        activityId: activity.id,
        agentWebhookDeliveryIds: activity.commentAgentWebhookDeliveryIds,
        boardWebhookDeliveryIds: activity.commentBoardWebhookDeliveryIds,
        notificationsCompletedAt: activity.commentNotificationsCompletedAt,
      },
    });
  }
  return { activity: serializeAgentRunActivity(activity), duplicate: true };
}

async function broadcastActivityChange(
  run: ActivityRunWithContext,
  originUserId: number,
) {
  if (run.taskId !== null) {
    if (run.task) {
      void refreshBoardForAgentRun(run.task.projectId, originUserId, { lifecycle: false, taskId: run.taskId }).catch(
        (error) => console.warn("[agent-run] board activity broadcast failed", error),
      );
    }
    void broadcastTaskComment(run.taskId, { originUserId }).catch((error) =>
      console.warn("[agent-run] task activity broadcast failed", error),
    );
    void broadcast(userChannel(originUserId), AGENT_CHAT_EVENT, {
      agentId: run.agentId,
    }).catch((error) =>
      console.warn("[agent-run] Agent Chat activity broadcast failed", error),
    );
  } else if (run.chatSession) {
    await broadcastChatSession(run.chatSession.id, [run.chatSession.userId]);
  }
}

export async function listAgentRunActivities(
  principal: AgentRunPrincipal,
  id: string,
) {
  const run = await findAccessibleRun(principal, id, prisma, (where) => prisma.agentRun.findFirst({
    where,
    select: {
      task: { select: { projectId: true } },
      activities: {
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: AGENT_RUN_ACTIVITY_LIST_LIMIT,
      },
    },
  }));
  if (run?.task) recordAgentBoardScopeMiss(run.task.projectId, "read");
  return run?.activities.reverse().map(serializeAgentRunActivity) ?? null;
}

export async function listTaskAgentRunActivities(
  userId: number,
  taskId: number,
) {
  const activities = await prisma.agentRunActivity.findMany({
    where: {
      type: { not: AgentRunActivityType.RESPONSE },
      run: {
        taskId,
        task: {
          status: { not: Status.Deleted },
          project: {
            status: { not: Status.Deleted },
            ...projectContentAccessWhere(userId),
          },
        },
      },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: AGENT_RUN_ACTIVITY_LIST_LIMIT,
    relationLoadStrategy: "join",
    include: {
      run: { select: { agent: { select: { displayName: true } } } },
    },
  });

  return activities.reverse().map((activity) => {
    const serialized = serializeAgentRunActivity(activity);
    const agentName = activity.run?.agent?.displayName?.trim();
    return agentName ? { ...serialized, agentName } : serialized;
  });
}

export async function createAgentRunActivity(
  principal: AgentRunPrincipal,
  id: string,
  input: AgentRunActivityInput,
  idempotencyKey: string | null,
  now = new Date(),
) {
  if (!principal.agentId) return null;
  const run = await findActivityRun(principal, id);
  if (!run) return null;
  if (run.task) recordAgentBoardScopeMiss(run.task.projectId, "write");
  const exactChatReply = input.type === "RESPONSE" && Boolean(run.chatSession);
  if (exactChatReply && !input.replyToMessageId) throw new AgentRunActivityInputError("replyToMessageId is required for chat responses");

  if (idempotencyKey !== null) {
    const existing = await findIdempotentActivity(run.id, idempotencyKey);
    if (existing) return replayCreatedActivity(run, principal, existing, input);
  }
  if (!NONTERMINAL_AGENT_RUN_STATUSES.includes(run.status)) {
    throw new AgentRunNotActiveError("Run is no longer active");
  }

  const persistenceInput: AgentRunActivityPersistenceInput = {
    ...input,
    access: principal,
    id: crypto.randomUUID(),
    runId: run.id,
    agentId: run.agentId,
    context: activityRunContext(run),
    idempotencyKey,
    createdAt: now,
  };
  let activity: AgentRunActivity | null = null;
  try {
    if (input.type === "RESPONSE" && run.task) {
      const { createCommentService } = await import(
        "@/utils/controllers/comments/createCommentService",
      );
      await createCommentService({
        text: toStoredHtml(input.text),
        creatorId: run.agent.user.id,
        taskId: run.task.id,
        ownerId: run.task.userId,
        currentUser: run.agent.user,
        agentId: run.agentId,
        accessUserId: principal.userId,
        teamScope: principal.teamScope,
        agentRunActivity: persistenceInput,
      });
    } else if (input.type === "RESPONSE" && run.chatSession) {
      activity = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "ChatSession" WHERE id = ${run.chatSession!.id} FOR UPDATE`;
        let replyToMessageId: string | null = null;
        if (exactChatReply) {
          const boundRun = await tx.agentRun.findFirst({ where: { id: run.id, status: { in: NONTERMINAL_AGENT_RUN_STATUSES }, chatPromptMessageId: input.replyToMessageId }, select: { id: true } });
          const target = await tx.chatMessage.findFirst({
            where: { sessionId: run.chatSession!.id },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            select: { id: true, role: true },
          });
          if (!boundRun || target?.role !== "human" || (input.replyToMessageId && target.id !== input.replyToMessageId)) {
            throw new AgentRunNotActiveError("Chat response does not target the current turn");
          }
          replyToMessageId = target.id;
        }
        await tx.chatMessage.create({
          data: {
            sessionId: run.chatSession!.id,
            content: input.text,
            role: "assistant",
            isDelivered: true,
            authorAgentId: run.agentId,
            ...(replyToMessageId ? { replyToMessageId } : {}),
            createdAt: now,
          },
        });
        const stored = await persistAgentRunActivity(tx, persistenceInput);
        await tx.chatSession.update({
          where: { id: run.chatSession!.id },
          data: { updatedAt: now },
        });
        return stored;
      });
    } else {
      activity = await prisma.$transaction((tx) =>
        persistAgentRunActivity(tx, persistenceInput),
      );
    }
  } catch (error) {
    if (idempotencyKey !== null && isUniqueConstraintError(error)) {
      const existing = await findIdempotentActivity(run.id, idempotencyKey);
      if (existing) return replayCreatedActivity(run, principal, existing, input);
    }
    if (exactChatReply && run.chatSession && isUniqueConstraintError(error)) {
      throw new AgentRunNotActiveError("Run is no longer active");
    }
    throw error;
  }

  activity ??= await prisma.agentRunActivity.findUnique({
    where: { id: persistenceInput.id },
  });
  if (!activity) throw new Error("Agent run activity was not persisted");
  if (!run.task || input.type !== "RESPONSE") {
    await broadcastActivityChange(run, principal.userId);
  }
  return { activity: serializeAgentRunActivity(activity), duplicate: false };
}

export async function selectAgentRunActivity(
  principal: AgentRunPrincipal,
  runId: string,
  activityId: string,
  selectedValue: string,
  now = new Date(),
) {
  if (principal.source !== "browser") return null;
  const run = await findActivityRun(principal, runId);
  if (!run) return null;
  const activity = await prisma.agentRunActivity.findFirst({
    where: { id: activityId, runId: run.id },
  });
  if (!activity) return null;
  if (activity.type !== "ELICITATION") {
    throw new AgentRunActivityInputError(
      "Only elicitation activities accept a selection",
    );
  }

  const options = storedAgentRunActivityOptions(activity.options);
  const option = options?.find(({ value }) => value === selectedValue);
  if (!option) {
    throw new AgentRunActivityInputError("value must match a stored option");
  }
  if (activity.selectedAt) {
    if (activity.selectedValue !== option.value) {
      throw new AgentRunSelectionConflictError(
        "This elicitation already has a different selection",
      );
    }
    if (run.task && activity.selectionCommentId) {
      if (!activity.selectedById) {
        throw new Error("Agent run selection creator was not persisted");
      }
      const selectedBy = await prisma.user.findUnique({
        where: { id: activity.selectedById },
        select: { id: true, email: true, displayName: true, photoURL: true },
      });
      if (!selectedBy) {
        throw new Error("Agent run selection creator was not found");
      }
      const { createCommentService } = await import(
        "@/utils/controllers/comments/createCommentService",
      );
      await createCommentService({
        text: toStoredHtml(activity.selectedLabel ?? option.label),
        creatorId: selectedBy.id,
        taskId: run.task.id,
        ownerId: run.task.userId,
        currentUser: selectedBy,
        accessUserId: principal.userId,
        teamScope: principal.teamScope,
        agentRunReplayComment: {
          id: activity.selectionCommentId,
          activityId: activity.id,
          agentWebhookDeliveryIds: activity.commentAgentWebhookDeliveryIds,
          boardWebhookDeliveryIds: activity.commentBoardWebhookDeliveryIds,
          notificationsCompletedAt: activity.commentNotificationsCompletedAt,
        },
      });
    }
    return { activity: serializeAgentRunActivity(activity), duplicate: true };
  }
  if (!NONTERMINAL_AGENT_RUN_STATUSES.includes(run.status)) {
    throw new AgentRunNotActiveError("Run is no longer active");
  }

  const selectionInput: AgentRunSelectionPersistenceInput = {
    runId: run.id,
    agentId: run.agentId,
    activityId: activity.id,
    context: activityRunContext(run),
    option,
    selectedById: principal.userId,
    selectedAt: now,
  };
  if (run.task) {
    const { createCommentService } = await import(
      "@/utils/controllers/comments/createCommentService",
    );
    await createCommentService({
      text: toStoredHtml(option.label),
      creatorId: principal.userId,
      taskId: run.task.id,
      ownerId: run.task.userId,
      currentUser: {
        id: principal.userId,
        displayName: principal.displayName,
      },
      accessUserId: principal.userId,
      teamScope: principal.teamScope,
      agentRunSelection: selectionInput,
    });
  } else if (run.chatSession) {
    const deliveryIds = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "ChatSession" WHERE id = ${run.chatSession!.id} FOR UPDATE`;
      const selectedRun = await persistAgentRunSelection(tx, selectionInput);
      const message = await tx.chatMessage.create({
        data: {
          sessionId: run.chatSession!.id,
          content: option.label,
          role: "human",
          isDelivered: true,
          authorUserId: principal.userId,
        },
      });
      const rebound = await tx.agentRun.updateMany({ where: { id: run.id, status: { in: NONTERMINAL_AGENT_RUN_STATUSES } }, data: { chatPromptMessageId: message.id } });
      if (rebound.count === 0) throw new AgentRunNotActiveError("Run is no longer active");
      await tx.chatSession.update({
        where: { id: run.chatSession!.id },
        data: { updatedAt: now },
      });
      const deliveryId = await persistAgentWebhookEvent(tx, {
        event: "run.prompted",
        agentId: run.agentId,
        projectId: null,
        taskId: null,
        ticketNumber: null,
        taskTitle: null,
        actor: {
          userId: principal.userId,
          displayName: principal.displayName,
        },
        runId: run.id,
        run: serializeAgentRun(selectedRun),
        prompt: option.label,
        signal: "select",
        selection: {
          activityId: activity.id,
          value: option.value,
          label: option.label,
        },
        chat: {
          sessionId: run.chatSession!.id,
          messageId: message.id,
          text: option.label,
          userName: principal.displayName,
        },
      });
      return deliveryId ? [deliveryId] : [];
    });
    await publishAgentWebhookDeliveries(deliveryIds);
  }

  const selected = await prisma.agentRunActivity.findUnique({
    where: { id: activity.id },
  });
  if (!selected) throw new Error("Agent run activity selection was not persisted");
  if (!run.task) await broadcastActivityChange(run, principal.userId);
  return { activity: serializeAgentRunActivity(selected), duplicate: false };
}
