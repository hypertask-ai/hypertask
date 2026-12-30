import { AgentId, UserId, projectIdSchema, taskIdSchema, userIdSchema } from "@/lib/ids";
import { wrapMcpRoute } from '@/lib/mcp/routeWrapper'
import { NextRequest } from 'next/server';
import { validateMcpAuth, checkMcpRateLimit } from '@/lib/mcp/auth';
import { requireRole } from '@/lib/mcp/agents/scopes';
import prisma from '@/lib/prisma';
import { getProjectWhere } from '@/utils/controllers/projects/getAllIncludes';
import { findTaskByIdentifier } from '@/lib/mcp/tasks/resolveTask';
import {
  CommentReactionResult,
  CommentReactionTarget,
  createCommentReactionHandler,
} from '@/lib/mcp/comments/reactionHandler';
import { lockCommentReactions } from '@/lib/mcp/comments/reactionLock';
import { writeCommentReaction, type ReactionAgent } from '@/lib/mcp/comments/reactionStore';
import { mapReactionWriteResult } from '@/lib/mcp/comments/reactionResponse';
import { loadVisibleReactionAgents } from '@/lib/mcp/comments/visibleReactionAgents';
import { persistCommentReactionWebhook, prepareCommentReactionWebhook } from '@/lib/agentWebhooks/commentReaction';
import { publishAgentWebhookDeliveries } from '@/lib/agentWebhooks/outbox';
import { broadcastTaskComment } from '@/lib/realtime/server';
import checkReminderAndCreateNotification from '@/utils/controllers/notifications/creation-service/check-reminder_create-notification';
import { sendDataNewCommentFCM } from '@/utils/controllers/FCM';

async function reactionAgent(agentId: AgentId | null): Promise<ReactionAgent | null> {
  if (!agentId) return null;
  const agent = await prisma.agent.findUnique({ where: { id: agentId }, select: { displayName: true } });
  return { id: agentId, displayName: agent?.displayName?.trim() || null };
}

async function setReaction(
  target: CommentReactionTarget,
  userId: UserId,
  emoji: string,
  active: boolean,
  agentId: AgentId | null
): Promise<CommentReactionResult> {
  const webhookInput = {
    commentId: target.commentId,
    reactorUserId: userId as UserId,
    reactorIsAgent: Boolean(agentId),
    reactorAgentId: agentId as AgentId | null ?? null,
    emoji,
    added: active,
  };
  const [agent, preparedWebhook] = await Promise.all([
    reactionAgent(agentId),
    active ? prepareCommentReactionWebhook(webhookInput) : Promise.resolve(null),
  ]);
  let deliveryIds: string[] = [];
  const result = await prisma.$transaction(async (tx) => {
    await lockCommentReactions(tx, target.commentId);
    const { wasActive, reaction, reactions } = await writeCommentReaction(tx, {
      commentId: target.commentId,
      taskId: target.taskId,
      userId,
      agent,
      emoji,
      active,
    });
    if (preparedWebhook && !wasActive && active) {
      deliveryIds = await persistCommentReactionWebhook(tx, preparedWebhook, webhookInput);
    }
    return { changed: wasActive !== active, reaction, reactions };
  });
  const [, mappedResult] = await Promise.all([
    publishAgentWebhookDeliveries(deliveryIds).catch((error) => {
      console.error('[comment-reaction] agent webhook publish failed', error);
    }),
    mapReactionWriteResult(result, (agentIds) =>
      loadVisibleReactionAgents(agentIds, userId, target.projectId)
    ),
  ]);
  return mappedResult;
}

async function notifyReaction(
  target: CommentReactionTarget,
  userId: UserId,
  emoji: string,
  active: boolean,
  result: CommentReactionResult,
  agentId: AgentId | null
) {
  const sideEffects: Promise<unknown>[] = [
    broadcastTaskComment(target.taskId, { originUserId: userId }),
  ];
  if (result.changed && active && target.creatorId && target.creatorId !== userId) {
    sideEffects.push((async () => {
      const [, devices] = await Promise.all([
        checkReminderAndCreateNotification(
          target.creatorId!,
          target.projectId,
          target.taskId,
          {
            commentId: target.commentId,
            taskId: target.taskId,
            reactionId: result.reaction?.id,
            userId: target.creatorId!,
            type: 'Reacted',
            projectId: target.projectId,
            fromUserId: userId,
            ...(agentId ? { fromAgentId: agentId } : {}),
          }
        ),
        prisma.subscribedDevices.findMany({
          relationLoadStrategy: "join",
          where: { userId: target.creatorId! },
          include: { user: true },
        }),
      ]);
      if (devices.length === 0) return;
      await sendDataNewCommentFCM({
        type: 'newComment',
        notificationTitle: `Reacted ${emoji} on your comment`,
        notificationBody: target.text.replace(/<[^>]+>/g, '').slice(0, 500),
        devices,
        payload: '',
        taskId: target.taskId,
        taskTitle: '',
        afterAppDomain: `detail/project-${target.projectId}/${target.taskUniqueIndex}#comment-${target.commentId}`,
      });
    })());
  }
  const outcomes = await Promise.allSettled(sideEffects);
  outcomes.forEach((outcome) => {
    if (outcome.status === 'rejected') {
      console.error('[comment-reaction] notification side effect failed', outcome.reason);
    }
  });
}

export const POST = wrapMcpRoute(createCommentReactionHandler({
  checkRateLimit: checkMcpRateLimit,
  validateAuth: validateMcpAuth,
  authorizeWrite: async (ctx) => ctx.agentId ? requireRole(ctx, 'write') : null,
  actorUserId: (ctx) => userIdSchema.parse(ctx.user.id),
  findTarget: async (ctx, commentId) => {
    const comment = await prisma.comment.findUnique({
      relationLoadStrategy: "join",
      where: { id: commentId, task: { project: getProjectWhere(ctx.user.id, ctx.agentId, ctx.teamScope) } },
      select: {
        id: true,
        taskId: true,
        creatorId: true,
        text: true,
        task: { select: { projectId: true, uniqueIndex: true } },
      },
    });
    if (!comment) return null;
    const task = await findTaskByIdentifier(
      ctx.user,
      { task_id: comment.taskId, ticket_number: null, unique_index: null, project_id: null },
      ctx.agentId, undefined, ctx.teamScope
    );
    if (!task) return null;
    return {
      commentId,
      taskId: taskIdSchema.parse(comment.taskId),
      projectId: projectIdSchema.parse(comment.task.projectId),
      creatorId: comment.creatorId,
      text: comment.text,
      taskUniqueIndex: comment.task.uniqueIndex,
    };
  },
  setReaction: (target, userId, emoji, active, ctx) =>
    setReaction(target, userId, emoji, active, ctx.agentId as AgentId | null ?? null),
  afterChange: (target, userId, emoji, active, result, ctx) =>
    notifyReaction(target, userId, emoji, active, result, ctx.agentId as AgentId | null ?? null),
}));
