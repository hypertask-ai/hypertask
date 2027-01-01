import type { BoardKnowledgePrincipal } from "@/lib/rag/retrieveBoardKnowledge";
import { projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes";
import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import type { AgentId, ProjectId, UserId } from "@/lib/ids";
import {
  AGENT_ROOM_BOT_TURN_LIMIT,
  mentionedRoomAgents,
  nextRoomBotDepth,
  roomBudgetWindow,
} from "@/lib/agents/roomPolicy";

export const AGENT_ROOM_MAX_MESSAGE_LENGTH = 8_000;
export const AGENT_ROOM_TRANSCRIPT_LIMIT = 200;
export const AGENT_ROOM_STOPPED_MESSAGE = "Turn stopped";
export const AGENT_ROOM_TURN_LIMIT_MESSAGE =
  "Bot exchange limit reached. Continue this work on the ticket.";
export const AGENT_ROOM_DAILY_BUDGET_MESSAGE =
  "Daily room turn budget reached. Continue tomorrow.";

export class AgentRoomError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const roomMessageInclude = {
  authorUser: { select: { id: true, displayName: true, photoURL: true } },
  authorAgent: {
    select: { id: true, displayName: true, photoURL: true },
  },
  task: { select: { id: true, ticketNumber: true, title: true } },
} satisfies Prisma.AgentRoomMessageInclude;

type RoomMessage = Prisma.AgentRoomMessageGetPayload<{
  include: typeof roomMessageInclude;
}>;

export function serializeAgentRoomMessage(message: RoomMessage) {
  return {
    id: message.id,
    role:
      message.role === "assistant" &&
      !message.authorAgentId &&
      !message.authorUserId
        ? ("system" as const)
        : message.role,
    content: message.content,
    botTurnDepth: message.botTurnDepth,
    createdAt: message.createdAt,
    stoppedAt: message.stoppedAt,
    replyToMessageId: message.replyToMessageId,
    author: message.authorAgent
      ? {
          type: "agent" as const,
          id: message.authorAgent.id,
          displayName: message.authorAgent.displayName,
          photoURL: message.authorAgent.photoURL,
        }
      : message.authorUser
        ? {
            type: "user" as const,
            id: String(message.authorUser.id),
            displayName: message.authorUser.displayName || "Hypertask user",
            photoURL: message.authorUser.photoURL,
          }
        : null,
    task: message.task
      ? {
          id: message.task.id,
          ticketNumber: message.task.ticketNumber,
          title: message.task.title,
        }
      : null,
  };
}

function extractTicketNumber(text: string): string | null {
  return text.match(/\b[A-Z][A-Z0-9]{1,9}-\d+\b/i)?.[0]?.toUpperCase() ?? null;
}

async function findRoomTask(
  tx: Prisma.TransactionClient,
  projectId: ProjectId,
  ticketNumber: string | null,
) {
  if (!ticketNumber) return null;
  return tx.task.findFirst({
    where: {
      projectId,
      status: { not: "Deleted" },
      ticketNumber: { equals: ticketNumber, mode: "insensitive" },
    },
    select: { id: true, ticketNumber: true, title: true },
  });
}

function throwFirstRejection(results: readonly PromiseSettledResult<unknown>[]) {
  for (const result of results) {
    if (result.status === "rejected") throw result.reason;
  }
}

export async function listAgentRoom(roomId: string, now = new Date(), principal?: BoardKnowledgePrincipal) {
  const scopedProject = principal?.teamScope != null ? projectContentAccessWhere(principal.userId, principal.agentId, principal.teamScope) : null;
  if (scopedProject && !await prisma.agentRoom.findFirst({ where: { id: roomId, project: scopedProject }, select: { id: true } })) throw new AgentRoomError("Room not found", 404);
  const messageScope: Prisma.AgentRoomMessageWhereInput = scopedProject ? { room: { project: scopedProject }, OR: [{ taskId: null }, { task: { project: scopedProject } }] } : {};
  const { start, end } = roomBudgetWindow(now);
  const [room, messages, agents, turnsUsed, pending] = await Promise.all([
    prisma.agentRoom.findUnique({
      where: { id: roomId },
      include: { project: { select: { id: true, name: true, title: true } } },
      relationLoadStrategy: "join",
    }),
    prisma.agentRoomMessage.findMany({
      where: { roomId, ...messageScope },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: AGENT_ROOM_TRANSCRIPT_LIMIT,
      include: roomMessageInclude,
      relationLoadStrategy: "join",
    }),
    prisma.member.findMany({
      where: {
        project: { agentRoom: { id: roomId } },
        status: "Accepted",
        agentId: { not: null },
        agent: { revokedAt: null, archivedAt: null },
      },
      orderBy: { agent: { displayName: "asc" } },
      select: {
        agent: {
          select: {
            id: true,
            displayName: true,
            photoURL: true,
            runtimeType: true,
          },
        },
      },
      relationLoadStrategy: "join",
    }),
    prisma.agentRoomMessage.count({
      where: {
        roomId,
        ...messageScope,
        authorAgentId: { not: null },
        createdAt: { gte: start, lt: end },
      },
    }),
    prisma.agentRoomDelivery.findMany({
      where: {
        handledAt: null,
        message: { roomId, stoppedAt: null, ...messageScope },
      },
      orderBy: { createdAt: "asc" },
      select: {
        messageId: true,
        agent: { select: { id: true, displayName: true } },
      },
      relationLoadStrategy: "join",
    }),
  ]);
  if (!room) throw new AgentRoomError("Room not found", 404);
  return {
    room: {
      id: room.id,
      projectId: room.projectId,
      name: room.project.title ?? room.project.name,
    },
    agents: agents.flatMap(({ agent }) => (agent ? [agent] : [])),
    messages: messages.reverse().map(serializeAgentRoomMessage),
    budget: { used: turnsUsed, limit: room.dailyTurnBudget },
    pending,
  };
}

export async function createHumanAgentRoomMessage(input: {
  roomId: string;
  userId: UserId;
  text: string;
  ticketNumber?: string | null;
  now?: Date;
}) {
  const text = input.text.trim();
  if (!text || text.length > AGENT_ROOM_MAX_MESSAGE_LENGTH) {
    throw new AgentRoomError("Message must be 1 to 8000 characters", 400);
  }

  const now = input.now ?? new Date();
  return prisma.$transaction(async (tx) => {
    const [room] = await tx.$queryRaw<
      Array<{ id: string; projectId: ProjectId; dailyTurnBudget: number }>
    >`SELECT "id", "projectId", "dailyTurnBudget" FROM "AgentRoom" WHERE "id" = ${input.roomId} FOR UPDATE`;
    if (!room) throw new AgentRoomError("Room not found", 404);

    const { start, end } = roomBudgetWindow(now);
    const turnsUsedRead = (async () => tx.agentRoomMessage.count({
      where: {
        roomId: room.id,
        authorAgentId: { not: null },
        createdAt: { gte: start, lt: end },
      },
    }))();
    const productBotRead = (async () => tx.member.findFirst({
      where: {
        projectId: room.projectId,
        status: "Accepted",
        agent: {
          revokedAt: null,
          archivedAt: null,
          displayName: { equals: "Product Bot", mode: "insensitive" },
        },
      },
      select: { agentId: true },
    }))();
    const taskRead = (async () => findRoomTask(
      tx,
      room.projectId,
      input.ticketNumber?.trim() || extractTicketNumber(text),
    ))();
    const [turnsUsedResult, productBotResult, taskResult] =
      await Promise.allSettled([turnsUsedRead, productBotRead, taskRead]);
    if (turnsUsedResult.status === "rejected") throw turnsUsedResult.reason;
    if (turnsUsedResult.value >= room.dailyTurnBudget) {
      throw new AgentRoomError("Daily room turn budget reached", 429);
    }
    if (productBotResult.status === "rejected") throw productBotResult.reason;
    const productBotId = productBotResult.value?.agentId;
    if (!productBotId) {
      throw new AgentRoomError("Product Bot is not on this board", 409);
    }
    if (taskResult.status === "rejected") throw taskResult.reason;
    const task = taskResult.value;

    const message = await tx.agentRoomMessage.create({
      data: {
        roomId: room.id,
        content: text,
        role: "human",
        exchangeId: crypto.randomUUID(),
        authorUserId: input.userId,
        taskId: task?.id,
        createdAt: now,
      },
      include: roomMessageInclude,
      relationLoadStrategy: "join",
    });
    const deliveryWrite = (async () => tx.agentRoomDelivery.create({
      data: { messageId: message.id, agentId: productBotId },
      select: { id: true },
    }))();
    const roomWrite = (async () => tx.agentRoom.update({
      where: { id: room.id },
      data: { updatedAt: message.createdAt },
      select: { id: true },
    }))();
    throwFirstRejection(await Promise.allSettled([deliveryWrite, roomWrite]));
    return serializeAgentRoomMessage(message);
  });
}

export async function createAgentRoomReply(input: {
  roomId: string;
  agentId: AgentId;
  principal?: BoardKnowledgePrincipal;
  text: string;
  replyToMessageId: string;
  ticketNumber?: string | null;
  now?: Date;
}) {
  const text = input.text.trim();
  if (!text || text.length > AGENT_ROOM_MAX_MESSAGE_LENGTH) {
    throw new AgentRoomError("text must be 1 to 8000 characters", 400);
  }
  if (!input.replyToMessageId.trim()) {
    throw new AgentRoomError("replyToMessageId is required", 400);
  }
  const now = input.now ?? new Date();

  return prisma.$transaction(async (tx) => {
    const [room] = await tx.$queryRaw<
      Array<{ id: string; projectId: ProjectId; dailyTurnBudget: number }>
    >`SELECT "id", "projectId", "dailyTurnBudget" FROM "AgentRoom" WHERE "id" = ${input.roomId} FOR UPDATE`;
    if (!room) throw new AgentRoomError("Room not found", 404);
    if (input.principal?.teamScope != null) {
      await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${room.projectId} FOR UPDATE`;
      if (!await tx.project.findFirst({ where: { id: room.projectId, ...projectContentAccessWhere(input.principal.userId, input.principal.agentId, input.principal.teamScope) }, select: { id: true } })) throw new AgentRoomError("Room not found", 404);
    }

    const existing = await tx.agentRoomMessage.findFirst({
      where: {
        roomId: room.id,
        replyToMessageId: input.replyToMessageId,
        authorAgentId: input.agentId,
      },
      include: roomMessageInclude,
      relationLoadStrategy: "join",
    });
    if (existing) {
      if (input.principal?.teamScope != null && existing.taskId != null && !await tx.task.findFirst({ where: { id: existing.taskId, project: projectContentAccessWhere(input.principal.userId, input.principal.agentId, input.principal.teamScope) }, select: { id: true } })) throw new AgentRoomError("Message not found", 404);
      return {
        message: serializeAgentRoomMessage(existing),
        duplicate: true,
        routedTo: [] as string[],
        turnLimitReached: existing.botTurnDepth >= AGENT_ROOM_BOT_TURN_LIMIT,
      };
    }

    const delivery = await tx.agentRoomDelivery.findUnique({
      where: {
        messageId_agentId: {
          messageId: input.replyToMessageId,
          agentId: input.agentId,
        },
      },
      include: { message: true },
      relationLoadStrategy: "join",
    });
    if (
      !delivery ||
      delivery.handledAt ||
      delivery.message.roomId !== room.id ||
      delivery.message.stoppedAt
    ) {
      throw new AgentRoomError("This room turn is no longer active", 409);
    }

    if (input.principal?.teamScope != null && delivery.message.taskId != null && !await tx.task.findFirst({ where: { id: delivery.message.taskId, project: projectContentAccessWhere(input.principal.userId, input.principal.agentId, input.principal.teamScope) }, select: { id: true } })) throw new AgentRoomError("Message not found", 404);

    const botTurnDepth = nextRoomBotDepth(delivery.message.botTurnDepth);
    if (botTurnDepth === null) {
      throw new AgentRoomError("Bot turn limit reached", 409);
    }
    const exchangeTurnsRead = (async () => tx.agentRoomMessage.count({
      where: {
        roomId: room.id,
        exchangeId: delivery.message.exchangeId,
        authorAgentId: { not: null },
      },
    }))();
    const { start, end } = roomBudgetWindow(now);
    const turnsUsedRead = (async () => tx.agentRoomMessage.count({
      where: {
        roomId: room.id,
        authorAgentId: { not: null },
        createdAt: { gte: start, lt: end },
      },
    }))();
    const taskRead = (async () =>
      (input.ticketNumber?.trim()
        ? await findRoomTask(tx, room.projectId, input.ticketNumber.trim())
        : null) ??
      (delivery.message.taskId
        ? await tx.task.findFirst({
            where: {
              id: delivery.message.taskId,
              projectId: room.projectId,
              status: { not: "Deleted" },
            },
            select: { id: true, ticketNumber: true, title: true },
          })
        : await findRoomTask(tx, room.projectId, extractTicketNumber(text))))();
    const [exchangeTurnsResult, turnsUsedResult, taskResult] =
      await Promise.allSettled([exchangeTurnsRead, turnsUsedRead, taskRead]);
    if (exchangeTurnsResult.status === "rejected") throw exchangeTurnsResult.reason;
    const exchangeTurns = exchangeTurnsResult.value;
    if (exchangeTurns >= AGENT_ROOM_BOT_TURN_LIMIT) {
      throw new AgentRoomError("Bot turn limit reached", 409);
    }
    if (turnsUsedResult.status === "rejected") throw turnsUsedResult.reason;
    const turnsUsed = turnsUsedResult.value;
    if (turnsUsed >= room.dailyTurnBudget) {
      throw new AgentRoomError("Daily room turn budget reached", 429);
    }
    if (taskResult.status === "rejected") throw taskResult.reason;
    const task = taskResult.value;

    const message = await tx.agentRoomMessage.create({
      data: {
        roomId: room.id,
        content: text,
        role: "assistant",
        exchangeId: delivery.message.exchangeId,
        botTurnDepth,
        replyToMessageId: delivery.message.id,
        authorAgentId: input.agentId,
        taskId: task?.id,
        createdAt: now,
      },
      include: roomMessageInclude,
      relationLoadStrategy: "join",
    });
    const turnLimitReached =
      exchangeTurns + 1 >= AGENT_ROOM_BOT_TURN_LIMIT;
    const dailyBudgetReached = turnsUsed + 1 >= room.dailyTurnBudget;

    const deliveryWrite = (async () => tx.agentRoomDelivery.update({
      where: { id: delivery.id },
      data: { handledAt: now },
      select: { id: true },
    }))();
    const runWrite = (async () => {
      if (!task) return;
      await tx.agentRun.create({
        data: {
          agentId: input.agentId,
          taskId: task.id,
          trigger: "RUNTIME",
          status: "DONE",
          title: `Agent room: ${task.ticketNumber ?? task.title}`,
          createdAt: now,
          lastActivityAt: now,
          activities: {
            create: {
              type: "ACTION",
              text,
              idempotencyKey: `agent-room:${message.id}`,
              createdAt: now,
            },
          },
        },
        select: { id: true },
      });
    })();
    const boardAgentsRead = (async () => {
      if (turnLimitReached || dailyBudgetReached) return null;
      return tx.member.findMany({
        where: {
          projectId: room.projectId,
          status: "Accepted",
          agentId: { not: null },
          agent: { revokedAt: null, archivedAt: null },
        },
        select: { agent: { select: { id: true, displayName: true } } },
        relationLoadStrategy: "join",
      });
    })();
    const [deliveryResult, runResult, boardAgentsResult] =
      await Promise.allSettled([deliveryWrite, runWrite, boardAgentsRead]);
    throwFirstRejection([deliveryResult, runResult]);
    if (boardAgentsResult.status === "rejected") throw boardAgentsResult.reason;
    const boardAgents = (boardAgentsResult.value ?? [])
      .flatMap(({ agent }) => (agent ? [agent] : []));
    const routedTo = mentionedRoomAgents(text, boardAgents, input.agentId);
    const touchRoom = async () => tx.agentRoom.update({
      where: { id: room.id },
      data: { updatedAt: now },
      select: { id: true },
    });
    if (turnLimitReached || dailyBudgetReached) {
      const pendingWrite = (async () => tx.agentRoomDelivery.updateMany({
        where: {
          handledAt: null,
          message: { roomId: room.id, exchangeId: delivery.message.exchangeId },
        },
        data: { handledAt: now },
      }))();
      const limitWrite = (async () => tx.agentRoomMessage.create({
        data: {
          roomId: room.id,
          content: turnLimitReached
            ? AGENT_ROOM_TURN_LIMIT_MESSAGE
            : AGENT_ROOM_DAILY_BUDGET_MESSAGE,
          role: "assistant",
          exchangeId: delivery.message.exchangeId,
          botTurnDepth,
          taskId: task?.id,
          createdAt: new Date(now.getTime() + 1),
        },
        select: { id: true },
      }))();
      throwFirstRejection(await Promise.allSettled([pendingWrite, limitWrite, touchRoom()]));
    } else if (routedTo.length > 0) {
      const routedWrite = (async () => tx.agentRoomDelivery.createMany({
        data: routedTo.map((agentId) => ({ messageId: message.id, agentId })),
        skipDuplicates: true,
      }))();
      throwFirstRejection(await Promise.allSettled([routedWrite, touchRoom()]));
    } else {
      await touchRoom();
    }
    return {
      message: serializeAgentRoomMessage(message),
      duplicate: false,
      routedTo,
      turnLimitReached,
    };
  });
}

export async function markAgentRoomMessageHandled(input: {
  messageId: string;
  agentId: AgentId;
  principal?: BoardKnowledgePrincipal;
  now?: Date;
}) {
  const updated = await prisma.agentRoomDelivery.updateMany({
    where: {
      messageId: input.messageId,
      agentId: input.agentId,
      ...(input.principal?.teamScope != null ? { message: {
        room: { project: projectContentAccessWhere(input.principal.userId, input.principal.agentId, input.principal.teamScope) },
        OR: [{ taskId: null }, { task: { project: projectContentAccessWhere(input.principal.userId, input.principal.agentId, input.principal.teamScope) } }],
      } } : {}),
      handledAt: null,
    },
    data: { handledAt: input.now ?? new Date() },
  });
  return updated.count > 0;
}

export async function stopAgentRoomTurn(input: {
  roomId: string;
  messageId: string;
  now?: Date;
}) {
  const now = input.now ?? new Date();
  return prisma.$transaction(async (tx) => {
    const [room] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "AgentRoom" WHERE "id" = ${input.roomId} FOR UPDATE
    `;
    if (!room) return false;
    const target = await tx.agentRoomMessage.findFirst({
      where: { id: input.messageId, roomId: room.id, stoppedAt: null },
      select: { exchangeId: true },
    });
    if (!target) return false;
    const stoppedDeliveries = await tx.agentRoomDelivery.updateMany({
      where: { messageId: input.messageId, handledAt: null },
      data: { handledAt: now },
    });
    if (stoppedDeliveries.count === 0) return false;
    const stopped = await tx.agentRoomMessage.updateMany({
      where: { id: input.messageId, roomId: room.id, stoppedAt: null },
      data: { stoppedAt: now },
    });
    if (stopped.count === 0) return false;
    const stoppedWrite = (async () => tx.agentRoomMessage.create({
      data: {
        roomId: room.id,
        content: AGENT_ROOM_STOPPED_MESSAGE,
        role: "assistant",
        exchangeId: target.exchangeId,
        createdAt: now,
      },
      select: { id: true },
    }))();
    const roomWrite = (async () => tx.agentRoom.update({
      where: { id: room.id },
      data: { updatedAt: now },
      select: { id: true },
    }))();
    throwFirstRejection(await Promise.allSettled([stoppedWrite, roomWrite]));
    return true;
  });
}
