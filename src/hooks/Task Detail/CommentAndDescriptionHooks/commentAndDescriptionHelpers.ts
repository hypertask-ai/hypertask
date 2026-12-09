import type { IComment } from "@/models/model";
import type { SerializedAgentRunActivity } from "@/lib/agentRuns/model";

const EMPTY_COMMENTS: IComment[] = [];
const EMPTY_AGENT_RUN_ACTIVITIES: SerializedAgentRunActivity[] = [];

export const normalizeCommentsQueryPayload = (payload: any) => {
  if (Array.isArray(payload)) {
    return {
      comments: payload as IComment[],
      lastReadAt: null,
      agentRunActivities: EMPTY_AGENT_RUN_ACTIVITIES,
    };
  }

  return {
    comments: Array.isArray(payload?.comments)
      ? (payload.comments as IComment[])
      : EMPTY_COMMENTS,
    lastReadAt: payload?.lastReadAt ?? null,
    agentRunActivities: Array.isArray(payload?.agentRunActivities)
      ? (payload.agentRunActivities as SerializedAgentRunActivity[])
      : EMPTY_AGENT_RUN_ACTIVITIES,
  };
};

const getCommentId = (comment: IComment) => Number(comment.id);

export const idsAreEqual = (left: number[], right: number[]) =>
  left.length === right.length && left.every((id, index) => id === right[index]);

const isNewCommentForSnapshot = (
  comment: IComment,
  userId: number,
  lastReadAt: string | Date | null
) => {
  if (comment.activity) return false;
  if (
    !comment.agentId &&
    (comment.creatorId === userId || comment.creator?.id === userId)
  ) {
    return false;
  }

  if (lastReadAt) {
    const commentTime = new Date(comment.createdAt).getTime();
    const lastReadTime = new Date(lastReadAt).getTime();
    if (Number.isFinite(commentTime) && Number.isFinite(lastReadTime)) {
      return commentTime > lastReadTime;
    }
  }

  return !(comment.seen ?? []).includes(userId);
};

export type UnreadSnapshot = {
  taskId: number;
  knownCommentIds: Set<number>;
  lastReadAt: string | Date | null;
};

export const getUnreadSnapshot = (
  comments: IComment[],
  taskId: number,
  userId: number,
  lastReadAt: string | Date | null,
  previous: UnreadSnapshot | null,
  newCommentIds: number[]
) => {
  const currentCommentIds = comments.map(getCommentId).filter(Number.isFinite);
  if (!previous || previous.taskId !== taskId) {
    return {
      snapshot: {
        taskId,
        knownCommentIds: new Set(currentCommentIds),
        lastReadAt,
      },
      ids: comments
        .filter((comment) => isNewCommentForSnapshot(comment, userId, lastReadAt))
        .map(getCommentId)
        .filter(Number.isFinite),
    };
  }

  const knownCommentIds = new Set(previous.knownCommentIds);
  const nextNewIdSet = new Set(newCommentIds);
  comments.forEach((comment) => {
    const commentId = getCommentId(comment);
    if (!Number.isFinite(commentId) || knownCommentIds.has(commentId)) return;
    knownCommentIds.add(commentId);
    if (isNewCommentForSnapshot(comment, userId, previous.lastReadAt)) {
      nextNewIdSet.add(commentId);
    }
  });
  return {
    snapshot: { ...previous, knownCommentIds },
    ids: currentCommentIds.filter((id) => nextNewIdSet.has(id)),
  };
};

export const openNewComments = (
  comments: IComment[],
  ids: number[],
  previous: Record<number, boolean>
) => {
  const newIdSet = new Set(ids);
  let changed = false;
  const next = { ...previous };
  comments.forEach((comment, index) => {
    if (newIdSet.has(getCommentId(comment)) && next[index] !== false) {
      next[index] = false;
      changed = true;
    }
  });
  return changed ? next : previous;
};

export const findCommentIndexAgainstActivity = (comments: IComment[]) => {
  let foundIndex = -1;
  for (let i = comments.length - 1; i >= 0; i--) {
    if (!comments[i]?.activity) {
      foundIndex = i;
      break;
    }
  }
  return foundIndex;
};

export const shouldEditDescription = (
  description: string,
  commentCount: number,
  emptyDescription: string,
  openAttachment?: boolean
) =>
  openAttachment ||
  (commentCount === 0 && description === "<p>Description</p>") ||
  description.length === 0 ||
  description === "<p></p>" ||
  description === emptyDescription;
