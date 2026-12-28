import { useEffect, useMemo, useState } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { INotification, IUser } from "@/models/model";
import type { IGlobalNotificationFocus } from "@/store";
import { inboxDataQueryKey } from "@/hooks/Inbox/useGetNotifications";
import { inboxConfig } from "@/lib/configs/inbox.config";
import { KeyCodes } from "@/lib/constants/keyboard-handler";
import { type InboxQueryPayload, type InboxTabMeta, isAIChatElementFocused } from "@/utils/helperFunctions/helperFunctions";
import { shouldPreserveNativeInboxTab } from "@/lib/inboxKeyboardNavigation";
import { getInitialInboxSplitIndex } from "@/lib/inboxSplitSettings";
import { matchesInboxSearch, resolveInboxGoTarget, resolveInboxTabTarget } from "@/app/inbox/inboxHelpers";
import type { ProjectId, UserId } from "@/lib/ids";
import { getLearnTutorialStorageKey, LEARN_TUTORIAL_STATE_UPDATED_EVENT, parseLearnTutorialState } from "@/lib/tutorial/learnTutorialState";
import { updateInboxOptimistically } from "@/lib/inboxSync/optimistic";
import type { Pages } from "@/hooks/MultiPages/Route/useHypertasksNavigate";

type Rows = INotification[][] | undefined;

const classNamesToReturnFrom: (string | undefined)[] = ["modal-open", "ProseMirror ProseMirror-focused", undefined];

type KeyDownDeps = {
  isApple: boolean; isMbl: boolean; commandsOpen: boolean; undoData: any[]; setInboxSearch: (value: string) => void;
  setShowInboxSearch: (value: boolean) => void; lastgClick: { current: number | null }; router: { back: () => void };
  queryClient: Pick<QueryClient, "refetchQueries">; undoHandler: (data: any, toastId: string) => Promise<void>;
  toggleShowCommands: () => void; navigate: (page: Pages, payload?: unknown) => void; navigateTabs: (index: number) => void;
  toggleCreateTask: () => void; focus: IGlobalNotificationFocus; tabCount: number;
};

export const createInboxKeyDownHandler = (deps: KeyDownDeps) => async (e: KeyboardEvent) => {
  const { isApple, isMbl, commandsOpen, undoData, setInboxSearch, setShowInboxSearch, lastgClick, router,
    queryClient, undoHandler, toggleShowCommands, navigate, navigateTabs, toggleCreateTask, focus, tabCount } = deps;
  var cmdControl = (isApple && e.metaKey) || (!isApple && e.ctrlKey);
  const shouldPreventEscape = document.querySelector(".bulk-active");
  const modalOpenOrCarouselExists = document.querySelector(".modal") || document.getElementById("carousel-container");
  const searchInputFocused = document.activeElement?.id === "search-inbox-filter-input";
  if (searchInputFocused) {
    if (e.keyCode === KeyCodes.ESCAPE) {
      (document.activeElement as HTMLElement).blur(); setInboxSearch(""); setShowInboxSearch(false);
    }
    if (e.keyCode === 70 && cmdControl) e.preventDefault();
    return;
  }
  if (e.keyCode === KeyCodes.TAB && shouldPreserveNativeInboxTab(document.activeElement)) return;
  if (isMbl && e.keyCode === KeyCodes.TAB) return;
  if (commandsOpen || modalOpenOrCarouselExists || document?.activeElement?.role === "dialog" ||
    document?.activeElement?.id === "modalButtons" || document.activeElement?.tagName === "INPUT" ||
    document.activeElement?.id === "htc" || classNamesToReturnFrom.includes(document?.activeElement?.className) ||
    document.activeElement?.id === "boardManager" || isAIChatElementFocused()) return;

  if (!isMbl && e.keyCode === 70 && cmdControl) {
    e.preventDefault(); setShowInboxSearch(true);
    setTimeout(() => { document.getElementById("search-inbox-filter-input")?.focus(); }, 0);
    return;
  }
  if (e.keyCode === KeyCodes.ESCAPE && !shouldPreventEscape) {
    router.back();
    queryClient.refetchQueries({ queryKey: inboxConfig.navigation.queryKeys.inbox });
  }
  if (e.keyCode === KeyCodes.Z && undoData.length > 0) {
    const firstUndoData = undoData[undoData.length - 1];
    undoHandler(firstUndoData, firstUndoData.id);
  }
  if (e.keyCode === KeyCodes.K && cmdControl) { e.preventDefault(); toggleShowCommands(); }
  if (e.keyCode === KeyCodes.G) lastgClick.current = new Date().getTime();
  const goTarget = resolveInboxGoTarget(e.keyCode, new Date().getTime(), lastgClick.current, inboxConfig.scroll.debounceGKeyMs);
  if (goTarget !== null) {
    lastgClick.current = null;
    if (goTarget === "defaultSplit") navigateTabs(inboxConfig.navigation.defaultSplitIndex);
    else { navigate(goTarget); return; }
  }
  if (e.keyCode === KeyCodes.C && !e.ctrlKey && !e.metaKey && !e.shiftKey) { e.preventDefault(); toggleCreateTask(); }
  if (e.keyCode === KeyCodes.TAB) {
    e.preventDefault(); navigateTabs(resolveInboxTabTarget(focus.currSplit, tabCount, e.shiftKey));
  }
};

type UnseenDeps = { notifications: InboxQueryPayload | undefined; queryClient: QueryClient; accountId: IUser["id"]; setRows: (rows: Rows) => void };

export const createUpdateUnseenNotification = ({ notifications, queryClient, accountId, setRows }: UnseenDeps) =>
  async (notificationId: string) => {
    const notification = notifications?.notifications.find((item) => item.id === notificationId);
    if (!notification) return;
    const cachePayload = updateInboxOptimistically({ queryClient, queryKey: inboxDataQueryKey(accountId as UserId), accountId,
      mutation: { type: "set_seen", notificationId, seen: !notification.seen } });
    if (!cachePayload) return;
    setRows(cachePayload.structuredData.data);
  };

type VisibleDeps = { notifications: Rows; inboxSearch: string; userId: IUser["id"]; tutorial?: string };
export const useInboxVisibleNotifications = ({ notifications, inboxSearch, userId, tutorial }: VisibleDeps) => {
  const [tutorialInboxNotificationIds, setTutorialInboxNotificationIds] = useState<Set<number> | null>(
    () => (tutorial === "1" ? new Set() : null));
  useEffect(() => {
    if (tutorial !== "1") {
      setTutorialInboxNotificationIds(null);
      return;
    }
    const readTutorialTargets = () => {
      const state = parseLearnTutorialState(window.sessionStorage.getItem(getLearnTutorialStorageKey(userId as UserId)));
      setTutorialInboxNotificationIds(new Set(state?.tutorialInboxTargets.map(({ notificationId }) => notificationId) ?? []));
    };
    readTutorialTargets();
    window.addEventListener(LEARN_TUTORIAL_STATE_UPDATED_EVENT, readTutorialTargets);
    return () => window.removeEventListener(LEARN_TUTORIAL_STATE_UPDATED_EVENT, readTutorialTargets);
  }, [userId, tutorial]);
  const visibleNotifications = useMemo(() => {
    const keyword = inboxSearch.trim().toLowerCase();
    if (!notifications) return notifications;
    const tutorialFiltered = tutorialInboxNotificationIds
      ? notifications.map((rows) => rows.filter((notification) => tutorialInboxNotificationIds.has(Number(notification.id))))
      : notifications;
    if (!keyword) return tutorialFiltered;
    return tutorialFiltered.map((rows) => rows.filter((notification) => matchesInboxSearch(notification, keyword)));
  }, [notifications, inboxSearch, tutorialInboxNotificationIds]);
  return { tutorialInboxNotificationIds, visibleNotifications };
};

type InitialSplitDeps = {
  tabs: InboxTabMeta[] | undefined; preselectedProject?: string; preselectedSplit?: string;
  urlSelectionProcessed: { current: boolean }; defaultSelectionProcessed: { current: boolean };
  navigateTabs: (index: number) => void;
};

export const useInitialInboxSplitSelection = ({
  tabs, preselectedProject, preselectedSplit, urlSelectionProcessed, defaultSelectionProcessed, navigateTabs,
}: InitialSplitDeps) => {
  useEffect(() => {
    if (window.location.pathname.startsWith("/detail/") && window.history.state?.cachedTaskDetail) return;
    const initialSplitIndex = getInitialInboxSplitIndex({ tabs: tabs as Array<InboxTabMeta & { projectId: ProjectId | null }> | undefined ?? [], split: preselectedSplit,
      projectId: preselectedProject as `${ProjectId}` | undefined, urlSelectionProcessed: urlSelectionProcessed.current,
      defaultSelectionProcessed: defaultSelectionProcessed.current });
    if (initialSplitIndex === null) return;
    if (preselectedProject || preselectedSplit) urlSelectionProcessed.current = true;
    else defaultSelectionProcessed.current = true;
    navigateTabs(initialSplitIndex);
  }, [tabs, preselectedProject, preselectedSplit]);
};
