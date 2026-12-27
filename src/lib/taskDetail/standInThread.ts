import { getUnreadSnapshot, normalizeCommentsQueryPayload } from "@/hooks/Task Detail/CommentAndDescriptionHooks/commentAndDescriptionHelpers";
import { mergeTaskThreadFeed } from "@/lib/agentRuns/taskActivityFeed";
import { heicPreviewUrl } from "@/lib/media/heicPreview";
import { isBrowserRenderableImage } from "@/lib/media/browserRenderableImage";
import { ensureAtLeastOneCommentIsOpen, processComments } from "@/utils/helperFunctions/TaskDetail";
import type { ITask, IUser } from "@/models/model";
import { FIRST_PAINT_THREAD_LIMIT } from "./holdTicketStart";
import { ticketStartFrom } from "./initialTicketPosition";

type LoadedThread = Parameters<typeof normalizeCommentsQueryPayload>[0];

const visibleRows = (loaded: LoadedThread) => {
  const { comments, agentRunActivities, lastReadAt } = normalizeCommentsQueryPayload(loaded);
  return { comments, lastReadAt, feed: mergeTaskThreadFeed(comments, agentRunActivities, false, true) };
};

export const threadFitsFirstPicture = (loaded: LoadedThread) =>
  !!loaded && visibleRows(loaded).feed.length <= FIRST_PAINT_THREAD_LIMIT;

export function standInThread({ loaded, taskId, viewerId, foldsComments, scrollSetting, searchParams }: {
  loaded: LoadedThread;
  taskId: ITask["id"];
  viewerId: IUser["id"];
  foldsComments: boolean;
  scrollSetting: string;
  searchParams: Parameters<typeof ticketStartFrom>[0]["searchParams"];
}) {
  const { comments, lastReadAt, feed } = visibleRows(loaded);
  if (feed.length > FIRST_PAINT_THREAD_LIMIT) return;
  const { ids } = getUnreadSnapshot(comments, taskId, viewerId, lastReadAt, null, []);
  const folded = ensureAtLeastOneCommentIsOpen(comments, processComments(comments, viewerId, foldsComments, "", ids));
  const rows = feed.flatMap((item) => {
    const comment = item.kind === "comment" && comments[item.commentIndex];
    if (!comment || comment.activity) return [];
    const id = Number(comment.id);
    const files = (comment.attachments ?? []).map(({ fileName: name, fileType, fileSource }) =>
      ({ name, picture: isBrowserRenderableImage(fileType, name) || heicPreviewUrl(fileSource, fileType, name) !== null }));
    return [{ comment, files, folded: !!folded[item.commentIndex], unread: ids.includes(id), firstUnread: ids[0] === id }];
  });
  return {
    rows,
    unreadCount: ids.length,
    ticketStart: ticketStartFrom({ searchParams, scrollSetting, lastReadAt, firstUnreadCommentId: ids[0] }),
  };
}
