import type { Prisma } from '@prisma/client';
import type { AgentId, CommentId, TaskId, UserId } from "@/lib/ids";

export type ReactionAgent = { id: string; displayName: string | null };

export type StoredCommentReaction = {
  id: string;
  createdAt: Date;
  emoji: string;
  userId: UserId;
  agentId: AgentId | null;
  agentDisplayName: string | null;
};

const REACTION_SELECT = {
  id: true,
  createdAt: true,
  emoji: true,
  userId: true,
  agentId: true,
  agentDisplayName: true,
} as const;

export function unifiedEmoji(emoji: string): string {
  return Array.from(emoji)
    .map((character) => character.codePointAt(0)!.toString(16))
    .join('-');
}

export async function writeCommentReaction(
  tx: Prisma.TransactionClient,
  input: {
    commentId: CommentId;
    taskId: TaskId;
    userId: UserId;
    agent: ReactionAgent | null;
    emoji: string;
    active: boolean;
  }
): Promise<{
  wasActive: boolean;
  reaction: StoredCommentReaction | null;
  reactions: StoredCommentReaction[];
}> {
  const { commentId, taskId, userId, agent, emoji, active } = input;
  const unified = unifiedEmoji(emoji);
  const agentId = agent?.id ?? null;
  const existing = await tx.reaction.findMany({
    where: { commentId, userId, unified, agentId },
    orderBy: { createdAt: 'asc' },
  });
  const wasActive = existing.some((reaction) => !reaction.isDeleted);
  let reaction: StoredCommentReaction | null = null;

  if (active) {
    const agentFields = agent ? { agentId: agent.id, agentDisplayName: agent.displayName } : {};
    reaction = existing[0]
      ? await tx.reaction.update({
          where: { id: existing[0].id },
          data: {
            isDeleted: false,
            emoji,
            unified,
            names: [emoji],
            taskId,
            updatedAt: new Date(),
            ...agentFields,
          },
          select: REACTION_SELECT,
        }) as StoredCommentReaction
      : await tx.reaction.create({
          data: {
            emoji,
            unified,
            names: [emoji],
            commentId,
            taskId,
            userId,
            ...agentFields,
          },
          select: REACTION_SELECT,
        }) as StoredCommentReaction;
    if (existing.length > 1) {
      await tx.reaction.updateMany({
        where: { id: { in: existing.slice(1).map((item) => item.id) } },
        data: { isDeleted: true, updatedAt: new Date() },
      });
    }
  } else if (existing.length > 0) {
    await tx.reaction.updateMany({
      where: { id: { in: existing.map((item) => item.id) } },
      data: { isDeleted: true, updatedAt: new Date() },
    });
  }

  const reactions = await tx.reaction.findMany({
    where: { commentId, isDeleted: false },
    select: REACTION_SELECT,
    orderBy: { createdAt: 'asc' },
  }) as StoredCommentReaction[];
  return { wasActive, reaction, reactions };
}
