import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { getVirtualItemKey } from "@/hooks/Task Detail/taskDetailGlobalStateHelpers";
import taskDetailConfig from "@/lib/configs/taskDetail.config";
import { useTaskContext } from "@/lib/contexts/TaskDetail/TaskProvider";
import { FIRST_PAINT_THREAD_LIMIT, startTicketInPlace, type TicketStart } from "@/lib/taskDetail/holdTicketStart";
import { initialTicketPosition } from "@/lib/taskDetail/initialTicketPosition";

type ThreadRow = { index: number; key: string; start: number };

export function useFirstPaintThread(enabled: boolean) {
  const { descriptionStart, virtualizeIndexes, visibleFeedItems, comments, newCommentIds, newCommentsLastReadAt, newCommentsSnapshotReady, cachedEditorAfterPaint, scrollSetting } = useTaskContext();
  const searchParams = useSearchParams();
  const { descriptionBottomVirtualIndex, commentsStartVirtualIndex, numberOfComments } = virtualizeIndexes;

  const startOfTicket = () => {
    const { commentId, reply, audio, inboxFlow } = taskDetailConfig.searchParams;
    const position = initialTicketPosition({
      hasDeepLink: !!searchParams && [commentId, reply, audio].some((param) => searchParams.get(param)),
      scrollSetting,
      fromInbox: !!searchParams?.get(inboxFlow),
      lastReadAt: newCommentsLastReadAt,
      firstUnreadCommentId: newCommentIds[0],
    });
    const ticketStart: TicketStart = position === "bottom" || position === "firstUnread" ? position : "top";
    const firstUnread = visibleFeedItems.find((item) => item.kind === "comment" && Number(comments[item.commentIndex]?.id) === newCommentIds[0]);
    return { ticketStart, firstUnreadRowId: ticketStart === "firstUnread" ? firstUnread?.id : undefined };
  };
  const [firstPaint] = useState(() => {
    const drawsThread = enabled && descriptionStart === "server" && numberOfComments <= FIRST_PAINT_THREAD_LIMIT;
    return { drawsThread, ...(drawsThread ? startOfTicket() : undefined) };
  });

  const [listStart, setListStart] = useState<ReturnType<typeof startOfTicket>>();
  const openedFromList = !!cachedEditorAfterPaint && newCommentsSnapshotReady && !window.location.hash;
  if (openedFromList && !listStart) setListStart(startOfTicket());
  const startsBelowTop = !!listStart && listStart.ticketStart !== "top";
  const readerScrolled = useRef(false);
  useEffect(() => {
    if (!cachedEditorAfterPaint) return;
    const onScroll = () => { readerScrolled.current = true; };
    const gestures = ["wheel", "touchmove"];
    gestures.forEach((gesture) => window.addEventListener(gesture, onScroll, { passive: true }));
    return () => gestures.forEach((gesture) => window.removeEventListener(gesture, onScroll));
  }, [cachedEditorAfterPaint]);
  useLayoutEffect(() => {
    if (startsBelowTop && !readerScrolled.current) startTicketInPlace();
  }, [startsBelowTop]);

  const threadRows: ThreadRow[] = firstPaint.drawsThread
    ? Array.from({ length: commentsStartVirtualIndex + numberOfComments - descriptionBottomVirtualIndex }, (_, offset) => {
        const index = descriptionBottomVirtualIndex + offset;
        return { index, key: getVirtualItemKey(index, virtualizeIndexes, visibleFeedItems, []), start: 0 };
      })
    : [];

  const { ticketStart, firstUnreadRowId } = listStart ?? firstPaint;
  return { ticketStart, firstUnreadRowId, threadRows };
}
