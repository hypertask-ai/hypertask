import prisma from "@/lib/prisma";
import type { AgentTokenTeamScope } from "@/lib/mcp/auth/types";
import { createFollowerService } from "@/utils/controllers/followers/createFollowerService";
import { withTaskReminderLock, withTaskStarWriteLock } from "@/lib/taskCardActions/writeLocks";
import { taskAccessWhere } from "@/utils/controllers/tasks/assertTaskAccess";
import { nextReminderRevision } from "@/utils/controllers/reminders/revision";
import { syncMyTasksSnoozeFromReminder } from "@/utils/controllers/tasks/myTasksSnooze";
import { broadcastInboxChange } from "@/lib/realtime/server";
import {
  cancelInboxReminderJob,
  cancelInboxReminderRevisionJob,
  cancelLegacyInboxReminderJobIfSafe,
  scheduleInboxReminderJob,
} from "@/utils/controllers/reminders/inboxReminderJobs";
import type { AgentId, TaskId, UserId } from "@/lib/ids";

export type TaskTrackingAction = "follow" | "unfollow" | "star" | "unstar" | "remind" | "read";

const reminderJobSelect = {
  id: true,
  userId: true,
  taskId: true,
  updatedAt: true,
  remindAt: true,
} as const;

type TrackingContext = {
  currentUser: { id: number };
  agentId?: AgentId | null;
  teamScope?: AgentTokenTeamScope | null;
};

export type TaskTrackingState = {
  following: boolean;
  starred: boolean;
  remindAt: string | null;
  reminderId: number | null;
};

export async function readTaskTracking({
  taskId,
  currentUser,
  agentId,
}: { taskId: TaskId } & TrackingContext): Promise<TaskTrackingState> {
  const [follower, starred, reminder] = await Promise.all([
    prisma.follower.findFirst({
      where: { taskId, userId: currentUser.id, agentId: agentId ?? null },
      select: { id: true },
    }),
    prisma.savedContent.findFirst({
      where: { taskId, userId: currentUser.id, type: "Private", commentId: null },
      select: { id: true },
    }),
    prisma.reminder.findFirst({
      where: { taskId, userId: currentUser.id, status: "Normal" },
      orderBy: { id: "desc" },
      select: { id: true, remindAt: true },
    }),
  ]);
  return {
    following: Boolean(follower),
    starred: Boolean(starred),
    remindAt: reminder?.remindAt?.toISOString() ?? null,
    reminderId: reminder?.id ?? null,
  };
}

async function findTask(taskId: TaskId, { currentUser, agentId, teamScope }: TrackingContext) {
  return prisma.task.findFirst({
    where: taskAccessWhere(currentUser.id, taskId, { agentId, teamScope }),
    select: { id: true, projectId: true },
  });
}

function throwFirstRejection(results: readonly PromiseSettledResult<unknown>[]) {
  for (const result of results) {
    if (result.status === "rejected") throw result.reason;
  }
}

export async function setTaskTracking({
  action,
  taskId,
  remindAt,
  ...context
}: {
  action: TaskTrackingAction;
  taskId: TaskId;
  remindAt?: string | null;
} & TrackingContext): Promise<{ status: number; body: Record<string, unknown> }> {
  if (action === "read") {
    const [taskResult, stateResult] = await Promise.allSettled([
      (async () => findTask(taskId, context))(),
      (async () => readTaskTracking({ taskId, ...context }))(),
    ]);
    if (taskResult.status === "rejected") throw taskResult.reason;
    if (!taskResult.value) return { status: 404, body: { message: "Task not found" } };
    if (stateResult.status === "rejected") throw stateResult.reason;
    return { status: 200, body: { taskId, action, ...stateResult.value } };
  }

  const task = await findTask(taskId, context);
  if (!task) return { status: 404, body: { message: "Task not found" } };

  if (action === "follow") {
    const result = await createFollowerService({
      userId: context.currentUser.id,
      taskId,
      mentionById: context.currentUser.id,
      agentId: context.agentId ?? null,
    });
    if (result.status !== 200 && result.status !== 201) {
      return { status: result.status, body: { message: result.body?.message ?? "Task not found" } };
    }
  }

  if (action === "unfollow") {
    await prisma.follower.deleteMany({
      where: { taskId, userId: context.currentUser.id, agentId: context.agentId ?? null },
    });
  }

  if (action === "star" || action === "unstar") {
    const where = {
      taskId,
      userId: context.currentUser.id,
      type: "Private" as const,
      commentId: null,
    };
    await withTaskStarWriteLock(taskId, async (tx) => {
      const existing = await tx.savedContent.findFirst({ where, select: { id: true } });
      if (action === "star" && !existing) {
        await tx.savedContent.create({
          data: { ...where, projectId: task.projectId },
          select: { id: true },
        });
      }
      if (action === "unstar" && existing) {
        await tx.savedContent.deleteMany({ where });
      }
    });
  }

  if (action === "remind") {
    const remindAtDate = remindAt ? new Date(remindAt) : null;
    if (!remindAtDate || Number.isNaN(remindAtDate.getTime())) {
      return { status: 400, body: { message: "remindAt must be a valid date" } };
    }
    const userId = context.currentUser.id;
    const hideOnMyTasks = true;
    const saved = await prisma.$transaction((tx) => withTaskReminderLock(tx, taskId, async () => {
      const existing = await tx.reminder.findMany({
        where: { userId, taskId },
        orderBy: { id: "asc" },
        select: { ...reminderJobSelect, createdAt: true, status: true },
      });
      const writeRevision = nextReminderRevision(existing);
      const active = existing.filter((item) => item.status === "Normal");
      const previous = active[0] ?? null;
      const [archivedResult, reminderResult, notificationResult, snoozeResult] = await Promise.allSettled([
        (async () => active.length > 1
          ? tx.reminder.updateMany({
              where: { id: { in: active.slice(1).map((item) => item.id) } },
              data: { status: "Archive", updatedAt: writeRevision },
            })
          : null)(),
        (async () => previous
          ? tx.reminder.update({
              where: { id: previous.id },
              data: {
                projectId: task.projectId,
                remindAt: remindAtDate,
                updatedAt: writeRevision,
                invokeCondition: "DurationComplete",
              },
              select: reminderJobSelect,
            })
          : tx.reminder.create({
              data: {
                userId,
                taskId,
                projectId: task.projectId,
                remindAt: remindAtDate,
                updatedAt: writeRevision,
                invokeCondition: "DurationComplete",
              },
              select: reminderJobSelect,
            }))(),
        (async () => tx.notification.updateMany({
          where: { userId, taskId, status: "Normal", agentId: null },
          data: { status: "Archive", archivedAt: new Date() },
        }))(),
        (async () => hideOnMyTasks
          ? syncMyTasksSnoozeFromReminder({ userId, taskId, snoozeUntil: remindAtDate, client: tx })
          : null)(),
      ]);
      if (archivedResult.status === "rejected") throw archivedResult.reason;
      if (reminderResult.status === "rejected") throw reminderResult.reason;
      throwFirstRejection([notificationResult, snoozeResult]);
      return { reminder: reminderResult.value, previous };
    }));
    const [queueResult, stateResult] = await Promise.allSettled([
      (async () => {
        throwFirstRejection(await Promise.allSettled([
          (async () => cancelInboxReminderJob(saved.reminder.userId, saved.reminder.taskId))(),
          (async () => cancelInboxReminderRevisionJob(saved.previous))(),
          (async () => cancelLegacyInboxReminderJobIfSafe(saved.reminder.userId, saved.reminder.taskId))(),
        ]));
        await scheduleInboxReminderJob(saved.reminder, remindAtDate);
      })(),
      (async () => readTaskTracking({ taskId, ...context }))(),
    ]);
    if (queueResult.status === "rejected") throw queueResult.reason;
    void broadcastInboxChange(userId as UserId, { originUserId: userId as UserId });
    if (stateResult.status === "rejected") throw stateResult.reason;
    return { status: 200, body: { taskId, action, ...stateResult.value } };
  }

  const state = await readTaskTracking({ taskId, ...context });
  return { status: 200, body: { taskId, action, ...state } };
}
