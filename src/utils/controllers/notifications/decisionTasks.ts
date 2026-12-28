import { Prisma } from "@prisma/client";
import type { CommentId, TaskId } from "@/lib/ids";
import prisma from "@/lib/prisma";
import { isFeatureEnabled } from "@/lib/flags";
import { pickDecisionComments, type DecisionMentionComment } from "@/lib/inboxDecisions";

export async function getDecisionComments(
  userId: number,
  inboxWhere: Prisma.NotificationWhereInput,
  isEnabled: (key: string, userId: number) => Promise<boolean> = isFeatureEnabled,
): Promise<Map<number, DecisionMentionComment>> {

  const mentions = await prisma.notification.findMany({
    relationLoadStrategy: "join",
    where: {
      ...inboxWhere,
      type: "Mentioned",
      taskId: { not: null },
      commentId: { not: null },
      comment: {
        is: {
          OR: [
            { commentText: { contains: "question:", mode: "insensitive" } },
            { text: { contains: "question", mode: "insensitive" } },
          ],
        },
      },
    },
    select: {
      taskId: true,
      commentId: true,
      comment: { select: { text: true, commentText: true, createdAt: true } },
    },
  });
  const candidates: DecisionMentionComment[] = mentions.flatMap((row) =>
    row.taskId != null && row.commentId != null && row.comment
      ? [{
          taskId: row.taskId as TaskId,
          commentId: row.commentId as CommentId,
          text: row.comment.text,
          commentText: row.comment.commentText,
          createdAt: row.comment.createdAt,
        }]
      : [],
  );
  const taskIds = [...new Set(candidates.map((comment) => comment.taskId))];
  if (!taskIds.length) return new Map();

  const [viewerComments, blockerClears] = await Promise.all([
    prisma.comment.findMany({
      where: { creatorId: userId, agentId: null, activity: { equals: Prisma.DbNull }, taskId: { in: taskIds } },
      select: { taskId: true, createdAt: true },
    }),
    prisma.comment.findMany({
      where: {
        taskId: { in: taskIds },
        activity: { path: ["data", "blockerCleared"], equals: true },
      },
      select: { taskId: true, createdAt: true },
    }),
  ]);
  return pickDecisionComments(
    candidates,
    viewerComments as { taskId: TaskId; createdAt: Date }[],
    blockerClears as { taskId: TaskId; createdAt: Date }[],
  );
}
