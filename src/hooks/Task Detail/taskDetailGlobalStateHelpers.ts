import type { IComment, ISavedContent, ITask, IUser } from "@/models/model";
import type { ViewVisibility } from "@prisma/client";
import type { UserId } from "@/lib/ids";
import { isCommentCreatedByUser } from "@/lib/htc/isCommentCreatedByUser";

export type TReturnFocusedEl =
  | "Description"
  | "Edit-Comment"
  | "New-Comment"
  | "Others"
  | undefined;
export interface IShow {
  commentId: number;
  show: boolean;
}

export function getVirtualizeIndexes(
  mobile: boolean,
  commentsLength: number,
  uploadingCommentsLength: number,
) {
  let currentCount = 0;

  const taskInfoVirtualIndex = mobile ? currentCount++ : -1;

  const descriptionVirtualIndex = currentCount++;

  const descriptionBottomVirtualIndex = currentCount++;

  const commentsStartVirtualIndex = currentCount;
  currentCount += commentsLength;

  const uploadingCommentsStartVirtualIndex = currentCount;
  currentCount += uploadingCommentsLength;

  const totalCount = currentCount;

  return {
    totalCount,
    taskInfoVirtualIndex,
    descriptionVirtualIndex,
    descriptionBottomVirtualIndex,
    commentsStartVirtualIndex,
    uploadingCommentsStartVirtualIndex,
    numberOfComments: commentsLength,
    numberOfUploadingComments: uploadingCommentsLength,
  };
}

export function getVirtualItemKey(
  index: number,
  virtualizeIndexes: ReturnType<typeof getVirtualizeIndexes>,
  visibleFeedItems: ReadonlyArray<{ id: string }>,
  uploadingComments: ReadonlyArray<{ id?: string | number }>,
) {
  if (index === virtualizeIndexes.taskInfoVirtualIndex) return "task-info";
  if (index === virtualizeIndexes.descriptionVirtualIndex) return "description";
  if (index === virtualizeIndexes.descriptionBottomVirtualIndex) {
    return "description-bottom";
  }
  const feedPosition = index - virtualizeIndexes.commentsStartVirtualIndex;
  if (feedPosition >= 0 && feedPosition < visibleFeedItems.length) {
    return visibleFeedItems[feedPosition].id;
  }
  const uploadingPosition =
    index - virtualizeIndexes.uploadingCommentsStartVirtualIndex;
  return `uploading-comment-${uploadingComments[uploadingPosition]?.id ?? uploadingPosition}`;
}

export function getTaskOptions(
  currentTask: ITask | null,
  isApple: boolean,
  showHistory: boolean,
) {
  return {
    isApple,
    isArchived: currentTask?.status === "Archive",
    hasNotifications: !!(
      currentTask?._count?.notifications &&
      currentTask?._count?.notifications > 0
    ),
    isKanban: false,
    hasSubtasks: !!(
      currentTask?.subTasks && currentTask?.subTasks.length > 0
    ),
    hasParent: !!currentTask?.parentTaskId,
    isStarred: !!(
      currentTask?.savedContent && currentTask?.savedContent?.length > 0
    ),
    showHistory,
    timeTrackingEnabled: !!currentTask?.project?.timeTrackingEnabled,
  };
}

export function getCommentOptions(
  comment: IComment | undefined,
  currentTask: ITask | null,
  userId: IUser["id"] | undefined,
  isApple: boolean,
  blockerCommentEnabled: boolean,
) {
  return {
    isApple,
    isCurrentUserCreator: isCommentCreatedByUser(
      comment,
      userId as UserId | undefined,
    ),
    isPinned: !!comment?.savedContent?.find((item) => item.type === "Public"),
    blockerCommentEnabled: blockerCommentEnabled && !!comment && !comment.activity,
    isBlocker: currentTask?.blockerCommentId === Number(comment?.id),
    isStarred: !!comment?.savedContent?.find(
      (item) => item.type === "Private"
    ),
    creatorId: comment?.creatorId,
  };
}

export function updateCommentSavedContent(
  comments: IComment[],
  commentId: string,
  type: ViewVisibility,
  content?: ISavedContent,
) {
  return comments.map((comment: IComment) => {
    if (comment.id.toString() === commentId.toString()) {
      const contentToSave = comment.savedContent
        ? [...comment.savedContent]
        : [];
      const filtered = contentToSave.filter((item) => item.type !== type);
      const updatedSavedContent: ISavedContent[] = content
        ? [...filtered, { ...content }]
        : [...filtered];
      return { ...comment, savedContent: updatedSavedContent };
    }
    return comment;
  });
}

export function getPinnedVirtualRange(
  normalRange: number[],
  cachedLayout: boolean,
  virtualizeIndexes: ReturnType<typeof getVirtualizeIndexes>,
) {
  if (cachedLayout) {
    const topRows = Array.from({ length: virtualizeIndexes.commentsStartVirtualIndex }, (_, index) => index);
    return Array.from(new Set([...topRows, ...normalRange])).sort((a, b) => a - b);
  }
  const pinned = virtualizeIndexes.descriptionVirtualIndex;
  if (pinned < 0 || normalRange.includes(pinned)) return normalRange;
  return Array.from(new Set([pinned, ...normalRange])).sort((a, b) => a - b);
}
