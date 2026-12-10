"use client";

import { useCallback, useMemo, useRef, type RefObject } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { IUserDraft } from "@/hooks/General/useGetUserDrafts";
import { inboxDataQueryKey } from "@/hooks/Inbox/useGetNotifications";
import { inboxConfig } from "@/lib/configs/inbox.config";
import { reconcileInboxKeyboardRow } from "@/lib/inboxKeyboardNavigation";
import { updateInboxOptimistically } from "@/lib/inboxSync/optimistic";
import type { INotification } from "@/models/model";
import { markNotificationSeen } from "@/utils/api/Inbox";
import {
  buildInboxTimeline,
  buildKeyboardRows,
  filterActiveDrafts,
} from "./inboxSplitHelpers";

type InboxTaskTarget = { projectId: number; uniqueIndex: number };

type InboxSplitInteractionsOptions = {
  notifications: INotification[];
  drafts: IUserDraft[];
  selectedSplit: string;
  draftSearchQuery: string;
  snapshot: Parameters<typeof buildInboxTimeline>[0]["snapshot"];
  showBoardAccessRequests: boolean;
  ranked: boolean;
  currentFocusIndex: number;
  activeKeyboardRowKey: string | null;
  resumesPosition: boolean;
  queryClient: QueryClient;
  queryKey?: readonly unknown[];
  currentUserId?: number;
  setTasksPlayList: (playlist: InboxTaskTarget[]) => void;
  navigateToTask: (
    projectId: number,
    taskUnqIdx: number,
    mode: "push",
    suffix: string,
  ) => void;
  prefetchInboxTaskDetail: (index: number) => void;
  taskRef: RefObject<HTMLDivElement | null>;
};

export const useInboxSplitInteractions = (
  options: InboxSplitInteractionsOptions,
) => {
  const {
    notifications,
    drafts,
    selectedSplit,
    draftSearchQuery,
    snapshot,
    showBoardAccessRequests,
    ranked,
    currentFocusIndex,
    activeKeyboardRowKey,
    resumesPosition,
    queryClient,
    queryKey,
    currentUserId,
    setTasksPlayList,
    navigateToTask,
    prefetchInboxTaskDetail,
    taskRef,
  } = options;
  const activeDrafts = useMemo(
    () =>
      filterActiveDrafts(drafts, notifications, selectedSplit, draftSearchQuery),
    [drafts, notifications, selectedSplit, draftSearchQuery],
  );
  const groupedInboxItems = useMemo(
    () =>
      buildInboxTimeline({
        notifications,
        drafts: activeDrafts,
        selectedSplit,
        snapshot,
        showBoardAccessRequests,
        ranked,
      }),
    [notifications, activeDrafts, selectedSplit, snapshot, showBoardAccessRequests, ranked],
  );
  const groupedInboxEntries = Object.entries(groupedInboxItems);
  const keyboardRows = useMemo(
    () => buildKeyboardRows(groupedInboxItems),
    [groupedInboxItems],
  );
  const fallbackKeyboardRowKey =
    keyboardRows.find(
      (row) =>
        row.item.kind === "notification" &&
        row.item.notificationIndex === currentFocusIndex,
    )?.key ?? null;
  const selectedKeyboardRow =
    activeKeyboardRowKey === null && !resumesPosition
      ? keyboardRows[0] ?? null
      : reconcileInboxKeyboardRow(
          keyboardRows,
          activeKeyboardRowKey,
          fallbackKeyboardRowKey,
        );
  const selectedKeyboardNotificationIndex =
    selectedKeyboardRow?.item.kind === "notification"
      ? selectedKeyboardRow.item.notificationIndex
      : null;
  const selectAllGroupKey = groupedInboxItems.today
    ? "today"
    : groupedInboxEntries[groupedInboxEntries.length - 1]?.[0];
  const openDraft = (draft: IUserDraft) => {
    setTasksPlayList(
      activeDrafts.map(({ task }) => ({
        projectId: task.projectId,
        uniqueIndex: task.uniqueIndex,
      })),
    );
    navigateToTask(
      draft.task.projectId,
      draft.task.uniqueIndex,
      "push",
      `?${inboxConfig.urls.queryParams.inboxFlow}&${inboxConfig.urls.queryParams.reply}`,
    );
  };
  const markSeenOnOpen = (notification: INotification) => {
    if (notification.seen || !notification.id) return;
    const cacheKey = queryKey ?? inboxDataQueryKey(currentUserId);
    if (currentUserId) {
      updateInboxOptimistically({
        queryClient,
        queryKey: cacheKey,
        accountId: currentUserId,
        mutation: { type: "set_seen", notificationId: notification.id, seen: true },
      });
    }
    void markNotificationSeen(Number.parseInt(notification.id)).finally(() =>
      queryClient.invalidateQueries({ queryKey: cacheKey, exact: true }),
    );
  };
  const currentHoveredDiv = useRef<number | null>(null);
  const debounceTimeout = useRef<NodeJS.Timeout | null>(null);
  const prefetchHoverTimeout = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const clearPrefetchHoverTimeout = useCallback(() => {
    if (!prefetchHoverTimeout.current) return;
    clearTimeout(prefetchHoverTimeout.current);
    prefetchHoverTimeout.current = null;
  }, []);
  const handleMouseLeave = () => {
    clearPrefetchHoverTimeout();
    if (debounceTimeout.current) {
      clearTimeout(debounceTimeout.current);
      debounceTimeout.current = null;
    }
    debounceTimeout.current = setTimeout(() => {
      if (currentHoveredDiv.current !== null && taskRef.current) {
        taskRef.current.blur();
        currentHoveredDiv.current = null;
      }
    }, inboxConfig.interactions.hover.debounceMs);
  };
  const handleTouchStart = useCallback(
    (index: number) => {
      clearPrefetchHoverTimeout();
      prefetchInboxTaskDetail(index);
    },
    [clearPrefetchHoverTimeout, prefetchInboxTaskDetail],
  );

  return {
    activeDrafts, groupedInboxEntries, keyboardRows, selectedKeyboardRow,
    selectedKeyboardNotificationIndex, selectAllGroupKey, openDraft,
    markSeenOnOpen, currentHoveredDiv, debounceTimeout, prefetchHoverTimeout,
    clearPrefetchHoverTimeout, handleMouseLeave, handleTouchStart,
  };
};
