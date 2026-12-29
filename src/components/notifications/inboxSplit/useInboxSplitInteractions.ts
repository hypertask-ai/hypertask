"use client";

import { useCallback, useEffect, useMemo, useRef, type RefObject } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { SetterOrUpdater } from "@/lib/state";
import type { IGlobalNotificationFocus } from "@/store";
import { useGetUserDrafts, type IUserDraft } from "@/hooks/General/useGetUserDrafts";
import { useBulkActions } from "@/hooks/MultiPages/useBulkActions";
import { usePrefetchInboxTaskDetail } from "@/hooks/Inbox/usePrefetchInboxTaskDetail";
import useUpdateInView from "@/hooks/Inbox/useUpdateInView";
import { inboxDataQueryKey } from "@/hooks/Inbox/useGetNotifications";
import type { UserId } from "@/lib/ids";
import { inboxConfig } from "@/lib/configs/inbox.config";
import { reconcileInboxKeyboardRow } from "@/lib/inboxKeyboardNavigation";
import { updateInboxOptimistically } from "@/lib/inboxSync/optimistic";
import type { INotification } from "@/models/model";
import { markAsUnseen, markNotificationSeen } from "@/utils/api/Inbox";
import {
  buildBulkActions,
  buildInboxTimeline,
  buildKeyboardRows,
  createInboxKeyController,
  filterActiveDrafts,
} from "./inboxSplitHelpers";

type InboxTaskTarget = { projectId: number; uniqueIndex: number };

type InboxSplitInteractionsOptions = {
  notifications: INotification[];
  value: number;
  index: number;
  selectedReset: INotification | null | undefined;
  initialFocus: number;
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
  taskRef: RefObject<HTMLDivElement | null>;
};

export const useInboxSplitInteractions = (
  options: InboxSplitInteractionsOptions,
) => {
  const {
    notifications,
    value,
    index,
    selectedReset,
    initialFocus,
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
    taskRef,
  } = options;
  const { drafts } = useGetUserDrafts(currentUserId);
  const prefetchInboxTaskDetail = usePrefetchInboxTaskDetail({ notifications, userId: currentUserId });
  const { updateInView } = useUpdateInView({
    value, index, selectedReset, initialFocus, _notifications: notifications,
  });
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
    const cacheKey = queryKey ?? inboxDataQueryKey(currentUserId as UserId | undefined);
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
  const markUnseen = (notification: INotification) => {
    void markAsUnseen(Number.parseInt(notification.id), notification.seen, undefined).finally(() =>
      queryClient.invalidateQueries({ queryKey: queryKey ?? inboxDataQueryKey(currentUserId as UserId | undefined), exact: true }),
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
    markSeenOnOpen, markUnseen, currentHoveredDiv, debounceTimeout, prefetchHoverTimeout,
    clearPrefetchHoverTimeout, handleMouseLeave, handleTouchStart,
    updateInView, drafts, prefetchInboxTaskDetail,
  };
};

export const useInboxSplitSync = ({ isActiveSplit, activeKeyboardRowKey, selectedKeyboardRowKey, selectedKeyboardNotificationIndex, currentFocusIndex, setActiveKeyboardRowKey, setGlobalFocus, notificationsCount, activeDraftsCount, reducedSearchActive, setIsInboxZero }: {
  isActiveSplit: boolean; activeKeyboardRowKey: string | null; selectedKeyboardRowKey: string | null;
  selectedKeyboardNotificationIndex: number | null; currentFocusIndex: number;
  setActiveKeyboardRowKey: (key: string | null) => void;
  setGlobalFocus: SetterOrUpdater<IGlobalNotificationFocus>;
  notificationsCount: number; activeDraftsCount: number; reducedSearchActive: boolean;
  setIsInboxZero: (value: boolean) => void;
}) => {
  useEffect(() => {
    if (!isActiveSplit) return;
    if (activeKeyboardRowKey !== selectedKeyboardRowKey) setActiveKeyboardRowKey(selectedKeyboardRowKey);
    if (selectedKeyboardNotificationIndex !== null && selectedKeyboardNotificationIndex !== currentFocusIndex) {
      setGlobalFocus((previous) => ({ ...previous, currIdx: selectedKeyboardNotificationIndex }));
    }
  }, [activeKeyboardRowKey, currentFocusIndex, isActiveSplit, selectedKeyboardNotificationIndex, selectedKeyboardRowKey, setActiveKeyboardRowKey, setGlobalFocus]);
  useEffect(() => {
    if (isActiveSplit && !reducedSearchActive) setIsInboxZero(notificationsCount === 0 && activeDraftsCount === 0);
  }, [isActiveSplit, notificationsCount, reducedSearchActive, activeDraftsCount, setIsInboxZero]);
};
export const useInboxSplitBulkActions = ({ notifications, handleBulkArchive, enableKeyboardShortcuts }: {
  notifications: INotification[]; handleBulkArchive: Parameters<typeof buildBulkActions>[0]; enableKeyboardShortcuts: boolean;
}) =>
  useBulkActions({
    items: notifications.map((x) => ({ ...x, id: parseInt(x.id) })),
    actions: buildBulkActions(handleBulkArchive),
    enableKeyboardShortcuts,
  });
export const useInboxSplitKeyboardListeners = ({ updateInView, handleKeyDown, handleKeyUp, prefetch, clearPrefetchHoverTimeout, value, index, focusIndex, deps }: {
  updateInView: () => void; handleKeyDown: (event: KeyboardEvent) => void | Promise<void>;
  handleKeyUp: (event: KeyboardEvent) => void; prefetch: (index: number) => void;
  clearPrefetchHoverTimeout: () => void; value: number; index: number; focusIndex: number; deps: unknown[];
}) => {
  useEffect(() => {
    updateInView();
    document.addEventListener("keydown", handleKeyDown as EventListener);
    document.addEventListener("keyup", handleKeyUp);
    return () => {
      document.removeEventListener("keydown", handleKeyDown as EventListener);
      document.removeEventListener("keyup", handleKeyUp);
    };
  }, deps);
  useEffect(() => {
    if (value !== index) return;
    const t = setTimeout(() => prefetch(focusIndex), 150);
    return () => clearTimeout(t);
  }, [focusIndex, index, prefetch, value]);
  useEffect(() => () => clearPrefetchHoverTimeout(), [clearPrefetchHoverTimeout]);
};

export const useInboxSplitKeyboardController = () => {
  const controller = useRef(createInboxKeyController()).current;
  const handleKeyUp = useCallback((event: KeyboardEvent) => {
    if (controller[event.keyCode]) controller[event.keyCode].pressed = false;
  }, [controller]);
  return { controller, handleKeyUp };
};
