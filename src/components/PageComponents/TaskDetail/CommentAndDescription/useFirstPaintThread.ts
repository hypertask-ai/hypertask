import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { getVirtualItemKey } from "@/hooks/Task Detail/taskDetailGlobalStateHelpers";
import taskDetailConfig from "@/lib/configs/taskDetail.config";
import { useTaskContext } from "@/lib/contexts/TaskDetail/TaskProvider";
import { FIRST_PAINT_THREAD_LIMIT, type TicketStart } from "@/lib/taskDetail/holdTicketStart";
import { initialTicketPosition } from "@/lib/taskDetail/initialTicketPosition";

type ThreadRow = { index: number; key: string; start: number };

export function useFirstPaintThread(enabled: boolean) {
  const { descriptionStart, virtualizeIndexes, visibleFeedItems, comments, newCommentIds, newCommentsLastReadAt, scrollSetting } = useTaskContext();
  const searchParams = useSearchParams();
  const { descriptionBottomVirtualIndex, commentsStartVirtualIndex, numberOfComments } = virtualizeIndexes;

  const [firstPaint] = useState(() => {
    const drawsThread = enabled && descriptionStart === "server" && numberOfComments <= FIRST_PAINT_THREAD_LIMIT;
    if (!drawsThread) return { drawsThread, ticketStart: undefined, firstUnreadRowId: undefined };
    const { commentId, reply, audio, inboxFlow } = taskDetailConfig.searchParams;
    const position = initialTicketPosition({
      hasDeepLink: [commentId, reply, audio].some((param) => searchParams?.get(param)),
      scrollSetting,
      fromInbox: !!searchParams?.get(inboxFlow),
      lastReadAt: newCommentsLastReadAt,
      firstUnreadCommentId: newCommentIds[0],
    });
    const ticketStart: TicketStart | undefined = position === "bottom" || position === "firstUnread" ? position : undefined;
    const firstUnread = visibleFeedItems.find((item) => item.kind === "comment" && Number(comments[item.commentIndex]?.id) === newCommentIds[0]);
    return { drawsThread, ticketStart, firstUnreadRowId: ticketStart === "firstUnread" ? firstUnread?.id : undefined };
  });

  const threadRows: ThreadRow[] = firstPaint.drawsThread
    ? Array.from({ length: commentsStartVirtualIndex + numberOfComments - descriptionBottomVirtualIndex }, (_, offset) => {
        const index = descriptionBottomVirtualIndex + offset;
        return { index, key: getVirtualItemKey(index, virtualizeIndexes, visibleFeedItems, []), start: 0 };
      })
    : [];

  return { ticketStart: firstPaint.ticketStart, firstUnreadRowId: firstPaint.firstUnreadRowId, threadRows };
}
