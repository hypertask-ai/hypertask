import prisma from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { broadcastBoardChange, broadcastInboxChange, broadcastTaskChange } from "@/lib/realtime/server";
import { validateProjectMemberIds } from "@/lib/mcp/tasks/services";
import { getProjectWhere } from "@/utils/controllers/projects/getAllIncludes";
import createActivity from "@/utils/controllers/activities/createActivity";
import { actingAgentSelect } from "@/lib/agents/activityAttribution";
import type { AgentTokenTeamScope } from "@/lib/mcp/auth/types";
import type { UserId, AgentId, TaskId, CommentId } from "@/lib/ids";

const AGENT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_DATABASE_ID = 2_147_483_647;

export async function setTaskWaitingOn({
  taskId,
  userId,
  waitingAgentId,
  blockerCommentId,
  reason,
  currentUser,
  agentId,
  teamScope,
}: {
  taskId: TaskId | number;
  userId?: UserId | number | null;
  waitingAgentId?: AgentId | string | null;
  blockerCommentId?: CommentId | number | null;
  reason?: string | null;
  currentUser: { id: number };
  agentId?: AgentId | string | null;
  teamScope?: AgentTokenTeamScope | null;
}) {

  const task = await prisma.task.findFirst({
    where: {
      id: taskId,
      status: { not: "Deleted" },
      project: agentId || teamScope
        ? { AND: [getProjectWhere(currentUser.id), getProjectWhere(currentUser.id, agentId, teamScope)] }
        : getProjectWhere(currentUser.id),
    },
    select: { projectId: true, waitingOnUserId: true, waitingOnAgentId: true, blockerCommentId: true },
  });
  if (!task) {
    return { status: 404, body: { message: "Task not found" } };
  }

  const clearsBlocker = blockerCommentId === null && task.blockerCommentId !== null;
  const clearReason = reason?.trim() || null;
  if (clearsBlocker && agentId && !clearReason) {
    return { status: 400, body: { message: "Say why the blocker is cleared: reason is required when an agent clears it" } };
  }

  const targetError = typeof waitingAgentId !== "string"
    ? null
    : userId != null
      ? "Provide a person or an agent, not both"
      : AGENT_UUID.test(waitingAgentId) ? null : "Agent id must be a UUID";
  const [blockerComment, waitingAgent, memberCheck, waitingOnUser, actingAgent] = await Promise.all([
    blockerCommentId != null
      ? prisma.comment.findFirst({
          where: { id: blockerCommentId, taskId, activity: { equals: Prisma.DbNull } },
          select: { id: true },
        })
      : null,
    typeof waitingAgentId === "string" && !targetError
      ? prisma.agent.findFirst({
          where: {
            id: waitingAgentId,
            revokedAt: null,
            archivedAt: null,
            members: { some: { projectId: task.projectId, status: "Accepted" } },
          },
          select: { id: true, displayName: true, userId: true, visibility: true },
        })
      : null,
    userId != null && !targetError ? validateProjectMemberIds(task.projectId, [userId]) : null,
    userId != null && !targetError && userId > 0 && userId <= MAX_DATABASE_ID
      ? prisma.user.findUnique({ where: { id: userId }, select: { displayName: true } })
      : null,
    clearsBlocker && agentId
      ? prisma.agent.findUnique({ where: { id: agentId }, select: actingAgentSelect })
      : null,
  ]);
  if (blockerCommentId != null && !blockerComment) {
    return { status: 400, body: { message: "Blocker comment must be a comment on this task" } };
  }
  if (targetError) {
    return { status: 400, body: { message: targetError } };
  }
  if (typeof waitingAgentId === "string" && !waitingAgent) {
    return { status: 400, body: { message: "Agent is not a member of this project." } };
  }
  if (memberCheck && (memberCheck.error || memberCheck.invalidIds.length > 0)) {
    return {
      status: memberCheck.error?.status ?? 400,
      body: { message: memberCheck.error?.message ?? `User ${userId} is not a member of this project.` },
    };
  }

  const data: Prisma.TaskUncheckedUpdateInput = {};
  let staleGuard: { waitingOnUserId?: null } = {};
  if (blockerCommentId !== undefined) data.blockerCommentId = blockerCommentId;
  if (userId !== undefined) {
    data.waitingOnUserId = userId;
    data.waitingOnSetById = userId === null ? null : currentUser.id;
    data.waitingOnSetAt = userId === null ? null : new Date();
    data.waitingOnAgentId = null;
  }
  if (waitingAgentId !== undefined) {
    data.waitingOnAgentId = waitingAgentId;
    if (waitingAgentId !== null) {
      data.waitingOnUserId = null;
      data.waitingOnSetById = currentUser.id;
      data.waitingOnSetAt = new Date();
    } else if (userId === undefined && task.waitingOnUserId == null) {
      data.waitingOnSetById = null;
      data.waitingOnSetAt = null;
      staleGuard = { waitingOnUserId: null };
    }
  }

  const taskUpdate = {
    where: { id: taskId, ...staleGuard },
    data,
    select: {
      id: true,
      ...(blockerCommentId !== undefined ? { blockerCommentId: true } : {}),
      waitingOnUserId: true,
      waitingOnSetById: true,
      waitingOnSetAt: true,
      ...(data.waitingOnAgentId !== undefined ? { waitingOnAgentId: true } : {}),
    },
  } satisfies Prisma.TaskUpdateArgs;

  const activityBody = {
    type: "TaskWaitingOn",
    data: {
      fromUserId: currentUser.id,
      fromUser: currentUser,
      ...(actingAgent ? { fromAgent: actingAgent } : {}),
      waitingOnDisplayName: waitingAgent?.displayName ?? waitingOnUser?.displayName ?? null,
      ...(waitingAgent ? {
        waitingOnAgentId: waitingAgent.id,
        ...(waitingAgent.visibility === "PRIVATE" ? { waitingOnPrivate: true, waitingOnAgentOwnerId: waitingAgent.userId } : {}),
      } : {}),
      ...(clearsBlocker ? { blockerCleared: true, reason: clearReason } : {}),
    },
  };

  const staleConflict = (error: unknown) => {
    if ((error as { code?: string })?.code === "P2025") return null;
    throw error;
  };
  let updatedTask;
  if (clearsBlocker) {
    updatedTask = await prisma.$transaction(async (tx) => {
      const updated = await tx.task.update(taskUpdate);
      await createActivity({ taskId, activityBody, transaction: tx });
      return updated;
    }).catch(staleConflict);
  } else {
    updatedTask = await prisma.task.update(taskUpdate).catch(staleConflict);
    if (updatedTask && (userId !== undefined || waitingAgentId !== undefined)) await createActivity({ taskId, activityBody });
  }
  if (!updatedTask) return { status: 409, body: { message: "Waiting on changed while you were editing it. Try again." } };

  void broadcastBoardChange(task.projectId, { originUserId: currentUser.id });
  if (blockerCommentId !== undefined) void broadcastTaskChange(taskId, { originUserId: currentUser.id });
  const nextAgentId = Object.prototype.hasOwnProperty.call(data, "waitingOnAgentId")
    ? data.waitingOnAgentId
    : task.waitingOnAgentId;
  const [previousAgent, mentions] = await Promise.all([
    task.waitingOnAgentId && task.waitingOnAgentId !== nextAgentId
      ? prisma.agent.findUnique({ where: { id: task.waitingOnAgentId }, select: { userId: true } })
      : null,
    clearsBlocker
      ? prisma.notification.findMany({
          where: { taskId, type: "Mentioned" },
          select: { userId: true },
          distinct: ["userId"],
        })
      : [],
  ]);
  for (const affectedUserId of new Set([
    ...(userId === undefined && waitingAgentId === undefined ? [] : [task.waitingOnUserId, userId, waitingAgent?.userId, previousAgent?.userId]).filter(
      (id): id is number => typeof id === "number"
    ),
    ...mentions.map((row) => row.userId),
  ])) {
    void broadcastInboxChange(affectedUserId, { originUserId: currentUser.id });
  }

  return { status: 200, body: updatedTask };
}
