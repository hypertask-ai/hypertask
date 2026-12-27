import type { UserId } from "@/lib/ids";
import { generalConfig } from "../configs/general.config";

type CommentAuthor = {
  creatorId?: number | string | null;
  creator?: { id?: number | string | null } | null;
};

const asUserId = (value: number | string | null | undefined): number | null => {
  if (value == null || value === "") return null;
  const id = Number(value);
  return Number.isFinite(id) ? id : null;
};

export function isCommentCreatedByUser(
  comment: CommentAuthor | null | undefined,
  userId: UserId | number | string | null | undefined,
): boolean {
  const id = asUserId(userId);
  if (comment == null || id == null) return false;
  return asUserId(comment.creatorId) === id || asUserId(comment.creator?.id) === id;
}

export function canDeleteComment(...[comment, userId]: Parameters<typeof isCommentCreatedByUser>): boolean {
  const hyperAiId = Number(process.env.NEXT_PUBLIC_HYPERAI_ID) || generalConfig.hyperAiId;
  return isCommentCreatedByUser(comment, userId) || asUserId(comment?.creatorId) === hyperAiId;
}
