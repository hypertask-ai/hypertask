
import { useCallback, useEffect, useLayoutEffect } from "react";
import { initialTicketPosition } from "@/lib/taskDetail/initialTicketPosition";
import { startedAtComment } from "@/lib/taskDetail/holdTicketStart";
import taskDetailConfig from "@/lib/configs/taskDetail.config";
import { descriptionContainerId } from "@/lib/constants/TaskDetail";
import type { TaskDetailKeyboardContext } from "./TaskDetailKeyboardContext";
import { useTaskContext } from "@/lib/contexts/TaskDetail/TaskProvider";
import { getTiptapEditorForMode } from "@/lib/snippets";
const startedInPlace = () =>
  !!window.__ticketStart && window.__ticketStart.path === window.location.pathname && !!document.querySelector('[data-ticket-start="bottom"], [data-ticket-start="firstUnread"] [data-ticket-first-unread]');
function deferredDescriptionEditorSettled(scope: ParentNode) {
  const editor = getTiptapEditorForMode("read-edit-description");
  return !!editor && !editor.isDestroyed &&
    !!scope.querySelector("#description-input")?.contains(editor.view.dom) &&
    !scope.querySelector('[data-composer-slot-settled="false"]');
}
const deferredEditorReadyCheck = (applies: boolean | undefined) => applies ? deferredDescriptionEditorSettled : null;
export function useTaskDetailInitialScroll(context: TaskDetailKeyboardContext) {
  const { cachedLayout, cachedEditorAfterPaint, newCommentsLastReadAt, liveRowsPendingFor, descriptionStart } = useTaskContext();
  const deferredEditorReady = deferredEditorReadyCheck((cachedEditorAfterPaint) && !cachedLayout);
  const waitsForLiveRows = liveRowsPendingFor(descriptionStart === "server");
  const { bottomScrollCancelRef, hasBottomScrolledRef, newCommentsSnapshotReady, newCommentIds, comments, visibleCommentIndices, virtualizer, virtualizeIndexes, setPriority_, priorityForTaskTQ, setEstimate_, estimateForTaskTQ, showCreateTaskModal, _parsedTask, initialScrollGenerationRef, scrollElementRef, initialScrollGuard, hasScrolledToUnreadRef, initialScrollViewportRef, _mbl, searchParams, scrollVirtualize, focusOn, scrollSetting, defaultCommentFocus } = context;


  const position = initialTicketPosition({
    hasDeepLink: false,
    scrollSetting,
    fromInbox: !!searchParams?.get(taskDetailConfig.searchParams.inboxFlow),
    lastReadAt: newCommentsLastReadAt,
    firstUnreadCommentId: newCommentIds[0],
  });

  useEffect(() => {
    setPriority_(priorityForTaskTQ);
    console.log("🚀 ~ TaskDetail ~ priorityForTaskTQ:", priorityForTaskTQ);
  }, [priorityForTaskTQ]);

  useEffect(() => {
    setEstimate_(estimateForTaskTQ);
    console.log("🚀 ~ TaskDetail ~ estimateForTaskTQ:", estimateForTaskTQ);
  }, [estimateForTaskTQ]);

  useEffect(() => {
    if (!showCreateTaskModal.show && _parsedTask?.projectId != null) {
      localStorage.setItem(taskDetailConfig.localStorage.mentionProjectId, _parsedTask.projectId);
    }
  }, [_parsedTask?.projectId, showCreateTaskModal.show]);

  const scrollWindowToBottomMobile = useCallback(() => {
    let cancelled = false;
    let lastHeight = -1;
    let stableFrames = 0;
    const startedAt = performance.now();
    let stableSince = startedAt;
    const generation = initialScrollGenerationRef.current;
    const scrollTarget = scrollElementRef?.current;
    const followsDeferredEditor = (height: number) => {
      if (!deferredEditorReady) return undefined;
      const now = performance.now();
      if (height !== lastHeight || !deferredEditorReady(scrollTarget ?? document)) stableSince = now;
      return now - stableSince < 300 && now - startedAt < 10000;
    };
    const cleanup = () => {
      cancelled = true;
    };

    const step = () => {
      if (cancelled || !initialScrollGuard.allows(generation)) return cleanup();
      const height =
        scrollTarget?.scrollHeight ?? document.documentElement.scrollHeight;
      (scrollTarget ?? window).scrollTo({ top: height, behavior: "auto" });
      const keepScrolling = followsDeferredEditor(height);
      if (height === lastHeight) stableFrames += 1;
      else {
        stableFrames = 0;
        lastHeight = height;
      }
      if (keepScrolling ?? (stableFrames < 3 && performance.now() - startedAt < 2500)) {
        requestAnimationFrame(step);
      } else {
        cleanup();
      }
    };
    requestAnimationFrame(step);
    return cleanup;
  }, [initialScrollGuard, scrollElementRef, deferredEditorReady]);

  useLayoutEffect(() => {
    const generation = initialScrollGuard.reset();
    initialScrollGenerationRef.current = generation;
    hasScrolledToUnreadRef.current = false;
    hasBottomScrolledRef.current = false;

    return () => {
      initialScrollGuard.invalidate(generation);
    };
  }, [_parsedTask.id, initialScrollGuard]);

  useLayoutEffect(() => {
    const previousViewport = initialScrollViewportRef.current;
    if (
      previousViewport.taskId === _parsedTask.id &&
      previousViewport.isMobile !== _mbl
    ) {
      initialScrollGuard.invalidate(initialScrollGenerationRef.current);
    }
    initialScrollViewportRef.current = {
      taskId: _parsedTask.id,
      isMobile: _mbl,
    };

    return initialScrollGuard.listen(scrollElementRef?.current ?? window);
  }, [_mbl, _parsedTask.id, initialScrollGuard, scrollElementRef]);

  useEffect(() => {
    const generation = initialScrollGenerationRef.current;
    const runInitialPositioning = (callback: () => void) =>
      initialScrollGuard.run(generation, callback);
    const hash = window.location.hash.substring(1);
    window.history.scrollRestoration = "manual";
    const commentIdFromParams = searchParams?.get(taskDetailConfig.searchParams.commentId);
    if (hash || commentIdFromParams) {
      const link = commentIdFromParams ?? hash;
      const commentId = parseInt(link.split("-")[1]);
      const inPlace = startedAtComment(link);
      const scrollToElement = () => {
        if (inPlace) focusOn(`comment-${comments.findIndex((comment) => Number(comment.id) === commentId)}`, false, "auto", "center", true);
        else scrollVirtualize(taskDetailConfig.elementIds.comment, commentId, undefined, true);
      };
      const timeout = setTimeout(
        () => runInitialPositioning(scrollToElement),
        inPlace ? 0 : taskDetailConfig.delays.scrollToElement
      );
      return () => clearTimeout(timeout);
    } else {
      if (searchParams?.get(taskDetailConfig.searchParams.reply)) {
        const timeout = setTimeout(
          () =>
            runInitialPositioning(() =>
              focusOn(taskDetailConfig.elementIds.commentInput)
            ),
          taskDetailConfig.delays.focusCommentInput
        );
        return () => clearTimeout(timeout);
      } else if (searchParams?.get(taskDetailConfig.searchParams.audio)) {
        const timeout = setTimeout(
          () =>
            runInitialPositioning(() =>
              focusOn(taskDetailConfig.elementIds.commentInput)
            ),
          taskDetailConfig.delays.focusCommentInput
        );
        document.getElementById(`${taskDetailConfig.audioButtons.createComment}-${taskDetailConfig.audioButtons.suffix}`)?.click();
        return () => clearTimeout(timeout);
      }
    }
    return undefined;
  }, [_parsedTask.id, cachedLayout]);

  useEffect(false ? () => {} : () => {
    const generation = initialScrollGenerationRef.current;
    const runInitialPositioning = (callback: () => void) =>
      initialScrollGuard.run(generation, callback);
    if (
      hasScrolledToUnreadRef.current ||
      !newCommentsSnapshotReady ||
      !initialScrollGuard.allows(generation)
    )
      return;

    if (waitsForLiveRows) return;

    const hash = window.location.hash.substring(1);
    const hasDeepLink =
      hash ||
      searchParams?.get(taskDetailConfig.searchParams.commentId) ||
      searchParams?.get(taskDetailConfig.searchParams.reply) ||
      searchParams?.get(taskDetailConfig.searchParams.audio);
    const fromInbox = !!searchParams?.get(taskDetailConfig.searchParams.inboxFlow);
    if (hasDeepLink) return;
    if (position === "top") {
      bottomScrollCancelRef.current?.();
      bottomScrollCancelRef.current = null;
      runInitialPositioning(() => {
        hasScrolledToUnreadRef.current = true;
        focusOn(descriptionContainerId, true, "auto", "start");
        (scrollElementRef?.current ?? window).scrollTo({ top: 0, behavior: "auto" });
      });
      return;
    }
    if (startedInPlace()) {
      hasScrolledToUnreadRef.current = true;
      hasBottomScrolledRef.current = position === "bottom";
      focusOn(position === "bottom" ? taskDetailConfig.elementIds.comment : `comment-${comments.findIndex((comment) => Number(comment.id) === newCommentIds[0])}`, false, "auto", "center", true);
      return;
    }
    if (position === "bottom") {
      const scrollToBottom = () => runInitialPositioning(() => {
        hasScrolledToUnreadRef.current = true;
        if (_mbl) {
          focusOn(taskDetailConfig.elementIds.comment, false, undefined, undefined, true);
          hasBottomScrolledRef.current = true;
          bottomScrollCancelRef.current = scrollWindowToBottomMobile();
        } else {
          defaultCommentFocus();
        }
      });
      if (_mbl && fromInbox) {
        scrollToBottom();
        return;
      }
      const timeout = setTimeout(
        scrollToBottom,
        _mbl ? taskDetailConfig.delays.mobileFocusComment : taskDetailConfig.delays.defaultCommentFocus
      );
      return () => clearTimeout(timeout);
    }

    const firstNewCommentIndex = newCommentIds.length
      ? comments.findIndex((comment) => Number(comment.id) === newCommentIds[0])
      : -1;
    const visiblePosition =
      firstNewCommentIndex === -1
        ? -1
        : visibleCommentIndices.indexOf(firstNewCommentIndex);

    if (visiblePosition === -1) return;

    bottomScrollCancelRef.current?.();
    bottomScrollCancelRef.current = null;
    const timeout = setTimeout(() => {
      runInitialPositioning(() => {
        hasScrolledToUnreadRef.current = true;
        focusOn(`comment-${firstNewCommentIndex}`, false);
        virtualizer.scrollToIndex(
          virtualizeIndexes.commentsStartVirtualIndex + visiblePosition,
          { align: "start", behavior: "auto" }
        );
        requestAnimationFrame(() => {
          runInitialPositioning(() => {
            (scrollElementRef?.current ?? window).scrollBy({
              top: -Math.round(window.innerHeight / 3),
              behavior: "auto",
            });
          });
        });
      });
    }, taskDetailConfig.delays.scrollToElement);

    return () => clearTimeout(timeout);
  }, [
    _parsedTask.id,
    comments,
    focusOn,
    initialScrollGuard,
    newCommentIds,
    newCommentsSnapshotReady,
    waitsForLiveRows,
    newCommentsLastReadAt,
    position,
    defaultCommentFocus,
    cachedLayout,
    scrollSetting,
    scrollElementRef,
    scrollWindowToBottomMobile,
    searchParams,
    virtualizer,
    virtualizeIndexes.commentsStartVirtualIndex,
    visibleCommentIndices,
  ]);
  return { scrollWindowToBottomMobile };
}

export type useTaskDetailInitialScrollValue = TaskDetailKeyboardContext & ReturnType<typeof useTaskDetailInitialScroll>;
