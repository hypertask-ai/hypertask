import prisma from "@/lib/prisma";
import {
  ITaskMoveActivity,
  ITaskPriorityActivity,
  ITaskEstimateActivity,
  ITaskAssignedActivity,
  ITaskArchiveActivity,
  ITaskUpdateDescriptionActivity,
} from "@/models/ActivityModels";
import scheduleTaskSummaryGeneration from "@/lib/queues/generateSummary";
import { sanitizeAgentCredentials } from "@/lib/agents/publicAgent";
import {
  activityAgentDisplayName,
  activityAgentId,
} from "@/lib/agents/activityAttribution";
import type { Prisma } from "@prisma/client";

interface IProps {
  activityBody:
    | ITaskAssignedActivity
    | ITaskMoveActivity
    | ITaskPriorityActivity
    | ITaskEstimateActivity
    | ITaskArchiveActivity
    | ITaskUpdateDescriptionActivity
    | any;
  taskId: number;
  runTaskSummary?: boolean;
  transaction?: Prisma.TransactionClient;
}

const createActivity = async ({
  activityBody,
  taskId,
  runTaskSummary,
  transaction,
}: IProps) => {
  const shouldRunTaskSummary = runTaskSummary ?? !transaction;
  if (shouldRunTaskSummary && transaction) {
    throw new Error("Task summary scheduling must occur after transaction commit");
  }
  const client = transaction ?? prisma;
  const safeActivityBody = sanitizeAgentCredentials(activityBody) as Prisma.InputJsonObject & {
    data: { fromUserId?: number; fromUser?: { id?: number } };
  };
  const fromUserId =
    safeActivityBody.data?.fromUserId ??
    safeActivityBody.data?.fromUser?.id;
  const needsTask =
    Boolean(fromUserId) ||
    (shouldRunTaskSummary && activityBody.type !== "TaskDescriptionUpdate");
  const createComment = () => client.comment.create({
    data: {
      text: "",
      taskId: taskId,
      activity: safeActivityBody,
      agentId: activityAgentId(safeActivityBody),
      agentDisplayName: activityAgentDisplayName(safeActivityBody),
    },
  });
  const readTask = () =>
    needsTask
      ? client.task.findUnique({
          where: { id: taskId },
          select: { updatedByUserIds: true, userId: true },
        })
      : null;
  const [comment, task] = transaction
    ? [await createComment(), await readTask()]
    : await Promise.all([createComment(), readTask()]);

  if (fromUserId && !task?.updatedByUserIds?.includes(fromUserId)) {
    await client.task.update({
      where: { id: taskId },
      data: {
        updatedAt: new Date(),
        updatedByUserIds: {
          push: fromUserId,
        },
      },
    });
  }

  if (shouldRunTaskSummary) {
    scheduleTaskSummaryGeneration({
      taskId,
      activityOnlyOwnerId: activityBody.type === "TaskDescriptionUpdate" ? null : task?.userId,
    });
  }

  return comment;
};
export default createActivity;
