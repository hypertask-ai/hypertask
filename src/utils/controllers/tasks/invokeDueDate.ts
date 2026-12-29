import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { filterProjectMutedUserIds } from "@/utils/controllers/notifications/projectMute";

type ClaimedDueDateRow = { userId: number };

type NotificationDatabase = Prisma.TransactionClient | typeof prisma;

const invokeDueDate = async (payload: {
  taskId: number;
  projectId: number;
}) => {
  const { taskId, projectId } = payload;
  return prisma.$transaction(async (tx) => {
    const claimed = await tx.$queryRaw<ClaimedDueDateRow[]>`
      UPDATE "Task"
      SET "dueDateNotifiedAt" = now()
      WHERE id = ${taskId}
        AND "projectId" = ${projectId}
        AND "dueDateNotifiedAt" IS NULL
        AND "dueDate" IS NOT NULL
        AND "dueDate" <= now()
        AND status NOT IN ('Deleted', 'Archive')
      RETURNING "userId"
    `;
    if (claimed.length === 0) return "skipped";

    await createDueDateOverdueNotifications(
      taskId,
      projectId,
      claimed[0].userId,
      tx,
    );
    return "invoked";
  });
};

export const createDueDateOverdueNotifications = async (
  taskId: number,
  projectId: number,
  taskCreatorId: number,
  database: NotificationDatabase = prisma,
) => {
  const [userIds, lastDueDate] = await Promise.all([
    getUserIdsForNotification(taskId, taskCreatorId, false, database),
    database.notification.findFirst({
      where: { taskId, type: "TaskDueDate" },
      orderBy: { createdAt: "desc" },
      select: { fromUserId: true, fromAgentId: true },
    }),
  ]);
  const fromUserId = lastDueDate?.fromUserId ?? taskCreatorId;
  const fromAgentId = lastDueDate?.fromAgentId ?? null;

  await createTaskNotifications(
    {
      fromAgentId,
      fromUserId,
      projectId,
      taskId,
      type: "TaskOverdue",
      userIds,
    },
    database,
  );
};

export const getUserIdsForNotification = async (
  taskId: number,
  taskCreatorId: number,
  assigneesOrCreator = false,
  database: NotificationDatabase = prisma,
) => {
  const assigneesOfTask = await database.assignees.findMany({
    where: {
      taskId: taskId,
      agentId: null,
      task: {
        status: { not: "Deleted" },
      },
    },
    select: { userId: true },
  });
  const assigneeIds = assigneesOfTask.map((assignee) => assignee.userId);
  const userIds = assigneesOrCreator && assigneeIds.length > 0
    ? assigneeIds
    : [taskCreatorId, ...assigneeIds];

  return [...new Set(userIds)];
};

export const createTaskNotifications = async ({
  fromAgentId,
  fromUserId,
  projectId,
  taskId,
  type,
  userIds,
}: {
  fromAgentId?: string | null;
  fromUserId: number;
  projectId: number;
  taskId: number;
  type: "TaskOverdue" | "TaskReminder";
  userIds: number[];
}, database: NotificationDatabase = prisma) => {
  const allowedUserIds = await filterProjectMutedUserIds(
    userIds,
    projectId,
    database,
  );
  if (allowedUserIds.length === 0) return allowedUserIds;

  await database.notification.createMany({
    data: allowedUserIds.map((userId) => ({
      status: "Normal" as const,
      seen: false,
      userId,
      fromUserId,
      ...(fromAgentId ? { fromAgentId } : {}),
      taskId,
      projectId,
      type,
    })),
  });

  return allowedUserIds;
};

export default invokeDueDate;
