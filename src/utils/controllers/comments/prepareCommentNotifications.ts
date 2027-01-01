import type { AgentId, CommentId, ProjectId, TaskId, UserId } from '@/lib/ids';
import type { CommentFanoutContext } from './commentFanoutTypes';

export async function prepareCommentNotifications(context: CommentFanoutContext) {
  const { dependencies } = context;
  const { broadcastInboxChange, recordHyperAiCommentOrigin, scheduleCommentSummaryGeneration, prisma, broadcastBoardChange, upsertCommentToTurbopuffer, scheduleTaskSummaryGeneration } = dependencies; // trufflehog:ignore
  const { task, creatorId, creatorIdNum, taskId, agentId, inboundEmailId, agentRunActivity, agentRunSelection, agentRunReplayComment, hyperAiId } = context as CommentFanoutContext & { taskId: TaskId };
  const { comment, resolvedDirectReplyUserId } = context.transactionResult;
  if (resolvedDirectReplyUserId != null) {
    void broadcastInboxChange(resolvedDirectReplyUserId as UserId, {
      originUserId: creatorId as UserId,
    });
  }
  const recordCommentOrigin = async () => {
    await recordHyperAiCommentOrigin({
      commentId: comment.id as CommentId,
      userId: creatorIdNum as UserId,
      taskId,
      agentId: agentId as AgentId | null | undefined ?? null,
      text: comment.text,
      createdAt: comment.createdAt,
    }).catch((error) =>
      console.warn(
        "[createCommentService] HyperAI comment receipt failed:",
        error,
      ),
    );
  };

  const clearsWaitingOn = !agentId && task.waitingOnUserId === creatorIdNum;

  const updateTaskPostComment = async () => {
    if (
      !inboundEmailId &&
      !agentRunActivity &&
      !agentRunSelection &&
      !agentRunReplayComment
    ) {
      await prisma.task.update({
        where: { id: taskId },
        data: {
          totalComments: { increment: 1 },
          lastCommentAt: new Date(),
          ...(creatorIdNum !== hyperAiId &&
          !task.updatedByUserIds?.includes(creatorIdNum)
            ? { updatedByUserIds: { push: creatorIdNum } }
            : {}),
        },
        select: { id: true },
      });
    }
    if (clearsWaitingOn) {
      const cleared = await prisma.task.updateMany({
        where: { id: taskId, waitingOnUserId: creatorIdNum },
        data: {
          waitingOnUserId: null,
          waitingOnSetById: null,
          waitingOnSetAt: null,
        },
      });
      if (cleared.count > 0) {
        void broadcastInboxChange(creatorIdNum as UserId, { originUserId: creatorIdNum as UserId });
        void broadcastBoardChange(task.projectId as ProjectId, {
          originUserId: creatorIdNum as UserId,
        });
      }
    }
  };

  const searchUpsert = upsertCommentToTurbopuffer(comment.id);
  const taskSummary = scheduleTaskSummaryGeneration({
    taskId,
    agentId: agentId ?? null,
    ownerUserId: task.userId,
  });
  if (!inboundEmailId) {
    void searchUpsert.catch((error) =>
      console.warn(
        "[createCommentService] search upsert failed:",
        error,
      ),
    );
    void taskSummary.catch((error) =>
      console.warn(
        "[createCommentService] task summary schedule failed:",
        error,
      ),
    );
  }

  const postCommitWork: Promise<unknown>[] = [
    recordCommentOrigin(),
    scheduleCommentSummaryGeneration({ commentId: comment.id, agentId: agentId ?? null, ownerUserId: task.userId }).catch(
      (err) =>
        console.warn(
          "[createCommentService] comment summary schedule failed:",
          err,
        ),
    ),
    updateTaskPostComment(),
    ...(inboundEmailId ? [searchUpsert, taskSummary] : []),
  ];
  await Promise.all(postCommitWork).catch(async (error) => {
    await Promise.allSettled(postCommitWork);
    throw error;
  });
}
