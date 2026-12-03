

"use client";

import { HTPR_7970_BULK_BLOCKED_INBOX_FLAG } from "@/lib/flags/definitions/htpr-7970-bulk-blocked-inbox";
import { HTPR_7840_BLOCKED_INBOX_ARCHIVE_FLAG } from "@/lib/flags/definitions/htpr-7840-blocked-inbox-archive";
import { HTPR_8264_INBOX_ROW_FILL_FLAG } from "@/lib/flags/definitions/htpr-8264-inbox-row-fill";
import { HTPR_8093_AGENT_CHAT_KEYS_FLAG } from "@/lib/flags/definitions/htpr-8093-agent-chat-keys";
import { HTPR_8868_INBOX_FIRST_ROW_FLAG } from "@/lib/flags/definitions/htpr-8868-inbox-first-row";
import { useGetUserPreferences } from "@/hooks/General/useGetUserPreferences";
import { HTPR_9071_INBOX_ZERO_IMAGE_FLAG } from "@/lib/flags/definitions/htpr-9071-inbox-zero-image";
import { hidesInboxZeroSplitTabs } from "@/lib/inboxSplitTabs";
import { HTPR_9076_NARROW_INBOX_LAYOUT_FLAG } from "@/lib/flags/definitions/htpr-9076-narrow-inbox-layout";

import {
  FC,
  ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { ChevronLeft, ChevronRight, Search, Settings2, X } from "lucide-react";
import {
  INotification,
  ISavedContent,
  ITask,
  IUser,
  QueryParams,
  TRemoveFromInboxMode,
} from "@/models/model";
import Goback from "@/assets/gobackicon.svg";
const loadInboxSplit = () => import("@/components/notifications/inboxSplit");
const ClientInboxSplit = dynamic(loadInboxSplit, { ssr: false });
const SeededInboxSplit = dynamic(() => import("@/components/notifications/inboxSplit"));
const loadInboxZeroSheet = () => import("@/components/notifications/InboxZeroSheet");
const InboxZeroSheet = dynamic(loadInboxZeroSheet, { ssr: false });
const loadManageSplitsModal = () => import("@/components/notifications/ManageSplitsModal");
const ManageSplitsModal = dynamic(loadManageSplitsModal, { ssr: false });
import { getInboxDocument } from "@/lib/firstScreen/inboxDocument";
import { useFirstScreenSurface } from "@/lib/firstScreen/SurfaceContext";
import FirstScreenMobileChrome from "@/components/Global/FirstScreenMobileChrome";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  inboxDataQueryKey,
  useGetNotifications,
} from "@/hooks/Inbox/useGetNotifications";
import dynamic from "next/dynamic";
import { useRecoilState } from "@/lib/state";
import {
  showCommandsAtom,
  showShortcutsAtom,
  globalNotificationFocusAtom,
  appShellRailAtom,
} from "@/store";
import Tooltip from "@/components/Common/Tooltip";
import { useUndoContext } from "@/hooks/General/useUndo";
let loadedCommands: typeof import("@/components/commands").default | undefined;
const loadCommands = () => import("@/components/commands").then((module) => {
  loadedCommands = module.default;
  return module;
});
import { useQueryClient } from "@tanstack/react-query";
import Image from "next/image";
import toast from "react-hot-toast";
import useGlobalFocusHandler from "@/hooks/Inbox/useGlobalFocusHandler";
import { useDeviceContext } from "@/lib/contexts/deviceContext";
import { type InboxQueryPayload, type InboxTabMeta, isAIChatElementFocused } from "@/utils/helperFunctions/helperFunctions";
import useHypertasksRecoilStates from "@/hooks/RecoilRoot/useHypertasksRecoilStates";
import { useStarAndPin } from "@/hooks/Task Detail/useStarAndPin";
import {
  BulkSelectionProvider,
  useBulkSelectionContext,
} from "@/lib/contexts/Inbox/BulkSelectionContext";
import { ArchiveNotificationIcon } from "@/lib/IconsLocal";
import RemindMeInbox from "@/components/notifications/inboxSplit/RemindMeInbox";
import { InboxSelectedCount } from "@/app/inbox/InboxSelectedCount";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_7111_INBOX_SELECTED_COUNT_FLAG, HTPR_7841_INBOX_KEEPS_SCROLL_FLAG, HTPR_9932_DEFER_HEAVY_STARTUP_CHUNKS_FLAG } from "@/lib/flags/keys";
import { inboxConfig } from "@/lib/configs/inbox.config";
import { KeyCodes } from "@/lib/constants/keyboard-handler";
import { useInboxZeroStyling } from "@/hooks/Inbox/useInboxZeroStyling";
import { useGetUserDrafts } from "@/hooks/General/useGetUserDrafts";
import InboxZeroState from "@/components/Common/InboxZeroState";
import useHypertasksNavigate from "@/hooks/MultiPages/Route/useHypertasksNavigate";

import { useWarmProjectsAllQuery } from "@/hooks/Homepage/useGetBoards";
import { resolveInboxFocusScroll } from "@/lib/inboxFocusScroll";
import SplitTitle from "@/components/notifications/inboxSplit/SplitTitle";
import { DEFAULT_INBOX_ZERO_RULES, type InboxZeroRules } from "@/lib/inboxZero";
import { HTPR_8046_ARCHIVE_SAFE_FLAG } from "@/lib/flags/definitions/htpr-8046-archive-safe";
import AppShellRail from "@/components/PageComponents/Kanban/HeaderComponents/AppShellRail";
import { useMobileView } from "@/lib/contexts/mobileContext";
import InboxNotifyNudge from "@/components/notifications/InboxNotifyNudge";
import GuestAuthLinks from "@/components/PageComponents/Kanban/HeaderComponents/GuestAuthLinks";
import {
  getLearnTutorialStorageKey,
  LEARN_TUTORIAL_STATE_UPDATED_EVENT,
  parseLearnTutorialState,
} from "@/lib/tutorial/learnTutorialState";
import {
  restoreInboxAfterUndo,
  updateInboxOptimistically,
} from "@/lib/inboxSync/optimistic";
import { canWarmPreviousBoardFromInbox } from "@/lib/inboxSync/warmPreviousBoard";
import MobileInboxSplitDock from "@/components/notifications/MobileInboxSplitDock";
import {
  resolveInboxOpeningPosition,
  shouldPreserveNativeInboxTab,
  shouldResumeInboxRow,
} from "@/lib/inboxKeyboardNavigation";
import { getInitialInboxSplitIndex } from "@/lib/inboxSplitSettings";

const Inbox = ({
  currentUser,
  queryParams,
  homepageRouter,
  originProject,
}: {
  currentUser: IUser;
  queryParams: QueryParams;
  homepageRouter: string;
  originProject: string;
}) => {
  const rowFill = useFlag(HTPR_8264_INBOX_ROW_FILL_FLAG);
  const archiveSafeEnabled = useFlag(HTPR_8046_ARCHIVE_SAFE_FLAG);
  const [archiveSafeRules, setArchiveSafeRules] = useState<InboxZeroRules | null>(null);
  const bulkBlockedInboxFlag = useFlag(HTPR_7970_BULK_BLOCKED_INBOX_FLAG);
  const blockedInboxArchive = useFlag(HTPR_7840_BLOCKED_INBOX_ARCHIVE_FLAG);
  const bulkBlockedInbox = bulkBlockedInboxFlag && blockedInboxArchive;
  const showSelectedCount = useFlag(HTPR_7111_INBOX_SELECTED_COUNT_FLAG);
  const inboxKeepsScroll = useFlag(HTPR_7841_INBOX_KEEPS_SCROLL_FLAG);
  const agentChatKeys = useFlag(HTPR_8093_AGENT_CHAT_KEYS_FLAG);
  const inboxFirstRow = useFlag(HTPR_8868_INBOX_FIRST_ROW_FLAG);
  const narrowInboxTabs = useFlag(HTPR_9076_NARROW_INBOX_LAYOUT_FLAG);
  const deferStartupChunks = useFlag(HTPR_9932_DEFER_HEAVY_STARTUP_CHUNKS_FLAG);
  const snapshot = useFirstScreenSurface(currentUser.id);
  const queryClient = useQueryClient();
  const [inboxDocument] = useState(() => {
    const candidate = getInboxDocument(snapshot, currentUser.id);
    const cached = queryClient.getQueryData<InboxQueryPayload>(inboxDataQueryKey(currentUser.id));
    return cached?.serverDocumentGeneration === candidate?.scope.generation ? candidate : null;
  });
  const [seeded] = useState(() => Boolean(inboxDocument));
  const { drafts } = useGetUserDrafts(currentUser.id, inboxDocument?.data.drafts);
  const InboxSplit = seeded ? SeededInboxSplit : ClientInboxSplit;
  const isMbl = useMobileView();
  const [appShellRail] = useRecoilState(appShellRailAtom);
  const appShellRailOn = appShellRail && !isMbl;
  const [globalFocus, setGlobalFocus] = useRecoilState(
    globalNotificationFocusAtom,
  );
  const { undoData, undoAction } = useUndoContext();
  const [trigger, setTrigger] = useState<"ShowAll" | undefined>(
    queryParams?.showAll === "true" ? "ShowAll" : undefined,
  );
  const lastgClick = useRef<number | null>(null);
  const preselectedSplitProcessed = useRef<boolean>(Boolean(inboxDocument));
  const initialResetToFirstDone = useRef<boolean>(Boolean(inboxDocument));
  const router = useRouter();
  const searchParams = useSearchParams();
  const preselectedProject = queryParams?.projectId;
  const preselectedSplit = queryParams?.split;
  const inboxTab = `${preselectedProject ?? ""}|${preselectedSplit ?? ""}`;
  const [openingTab] = useState(inboxTab);
  const [inboxOpening] = useState(() =>
    inboxFirstRow
      ? resolveInboxOpeningPosition({
          split: preselectedSplit,
          projectId: preselectedProject,
          lastIndex: globalFocus.currIdx,
        })
      : { index: globalFocus.currIdx ?? 0, resumes: false },
  );
  const notificationsQuery = useGetNotifications(currentUser.id);
  useWarmProjectsAllQuery({
    user: currentUser,
    projectId: originProject,
    enabled: canWarmPreviousBoardFromInbox(notificationsQuery.data),
  });
  const { data: _notificationsTQ } = notificationsQuery;
  const [showShortucts, _] = useRecoilState(showShortcutsAtom);
  const { toggleShowCommands, toggleCreateTaskGlobally } =
    useHypertasksRecoilStates();
  const [showCommands, setShowCommands] = useRecoilState(showCommandsAtom);
  const [commands, setCommands] = useState(() => loadedCommands);
  const HypertasksCommands = loadedCommands ?? commands;
  const commandFocusProxy = useRef<HTMLInputElement>(null);
  const [inboxContentReady, setInboxContentReady] = useState(false);
  const onInboxContentReady = useCallback(() => setInboxContentReady(true), []);
  const warmCommands = useCallback(() => {
    if (loadedCommands) return;
    void loadCommands().then(({ default: Commands }) => {
      setCommands(() => Commands);
    }).catch(() => {});
  }, []);
  useLayoutEffect(() => {
    if (showCommands.show && !HypertasksCommands) {
      commandFocusProxy.current?.focus({ preventScroll: true });
    } else if (!showCommands.show && commandFocusProxy.current) {
      if (document.activeElement === commandFocusProxy.current) {
        commandFocusProxy.current.blur();
      }
      commandFocusProxy.current.value = "";
    }
  }, [showCommands.show, HypertasksCommands]);
  useEffect(() => {
    void loadInboxSplit().catch(() => {});
    if (!deferStartupChunks) void Promise.all([loadInboxZeroSheet(), loadManageSplitsModal()]).catch(() => {});
    document.addEventListener("pointerdown", warmCommands, { capture: true, passive: true });
    document.addEventListener("touchstart", warmCommands, { capture: true, passive: true });
    document.addEventListener("keydown", warmCommands, true);
    return () => {
      document.removeEventListener("pointerdown", warmCommands, true);
      document.removeEventListener("touchstart", warmCommands, true);
      document.removeEventListener("keydown", warmCommands, true);
    };
  }, [deferStartupChunks, warmCommands]);
  useEffect(() => {
    if (showCommands.show && !HypertasksCommands) warmCommands();
  }, [showCommands.show, HypertasksCommands, warmCommands]);
  useEffect(() => {
    if (!notificationsQuery.isFetched || !inboxContentReady) return;
    let idle: number | undefined;
    let timer: number | undefined;
    let frame = window.requestAnimationFrame(() => {
      frame = window.requestAnimationFrame(() => {
        if (window.requestIdleCallback) idle = window.requestIdleCallback(warmCommands, { timeout: 5000 });
        else timer = window.setTimeout(warmCommands, 2000);
      });
    });
    return () => {
      window.cancelAnimationFrame(frame);
      if (idle !== undefined) window.cancelIdleCallback(idle);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [notificationsQuery.isFetched, inboxContentReady, warmCommands]);
  const [__notifications, _setNotifications] = useState<INotification[][] | undefined>(() => inboxDocument?.data.payload.structuredData.data);
  const [showInboxSearch, setShowInboxSearch] = useState(false);
  const [showManageSplits, setShowManageSplits] = useState(false);
  const [inboxSearch, setInboxSearch] = useState("");
  const [tutorialInboxNotificationIds, setTutorialInboxNotificationIds] =
    useState<Set<number> | null>(
      queryParams?.tutorial === "1" ? new Set() : null,
    );
  useEffect(() => {
    if (queryParams?.tutorial !== "1") {
      setTutorialInboxNotificationIds(null);
      return;
    }
    const readTutorialTargets = () => {
      const state = parseLearnTutorialState(
        window.sessionStorage.getItem(
          getLearnTutorialStorageKey(currentUser.id),
        ),
      );
      setTutorialInboxNotificationIds(
        new Set(
          state?.tutorialInboxTargets.map(
            ({ notificationId }) => notificationId,
          ) ?? [],
        ),
      );
    };
    readTutorialTargets();
    window.addEventListener(
      LEARN_TUTORIAL_STATE_UPDATED_EVENT,
      readTutorialTargets,
    );
    return () =>
      window.removeEventListener(
        LEARN_TUTORIAL_STATE_UPDATED_EVENT,
        readTutorialTargets,
      );
  }, [currentUser.id, queryParams?.tutorial]);
  const visibleNotifications = useMemo(() => {
    const keyword = inboxSearch.trim().toLowerCase();
    if (!__notifications) return __notifications;

    const tutorialFiltered = tutorialInboxNotificationIds
      ? __notifications.map((notifications) =>
          notifications.filter((notification) =>
            tutorialInboxNotificationIds.has(Number(notification.id)),
          ),
        )
      : __notifications;
    if (!keyword) return tutorialFiltered;

    return tutorialFiltered.map((notifications) =>
      notifications.filter(
        (notification) =>
          notification.task?.title?.toLowerCase().includes(keyword) ||
          notification.task?.ticketNumber?.toLowerCase().includes(keyword),
      ),
    );
  }, [__notifications, inboxSearch, tutorialInboxNotificationIds]);
  const [_notifications, setNotifications] = useState<INotification[] | undefined>(() => inboxDocument?.data.payload.structuredData.data[inboxDocument.selection.split ?? 0]);
  const [_selectedInbox, setSelectedInbox] = useState<INotification | null | undefined>(() => inboxDocument?.data.payload.structuredData.data[inboxDocument.selection.split ?? 0]?.[0]);
  const [initialIndexReset, setInitialIndexReset] = useState<number>(
    inboxOpening.index,
  );
  const classNamesToReturnFrom = [
    "modal-open",
    "ProseMirror ProseMirror-focused",
    undefined,
  ];
  const { archiveNotificationGetter, bulkArchiveNotifications } =
    useGlobalFocusHandler();
  const { starTask } = useStarAndPin();
  const { navigate } = useHypertasksNavigate();
  const isApple = useDeviceContext();

  const handleKeyDown = async (e: KeyboardEvent) => {
    var cmdControl = (isApple && e.metaKey) || (!isApple && e.ctrlKey);
    const shouldPreventEscape = document.querySelector(".bulk-active");
    const modalOpenOrCarouselExists =
      document.querySelector(".modal") ||
      document.getElementById("carousel-container");
    const isAIChatTiptapFocused = agentChatKeys
      ? isAIChatElementFocused()
      : Boolean(
          document
            .getElementById("ai-chat-tiptap-editor")
            ?.contains(document.activeElement)
        );

    const searchInputFocused =
      document.activeElement?.id === "search-inbox-filter-input";

    if (searchInputFocused) {
      if (e.keyCode === KeyCodes.ESCAPE) {
        (document.activeElement as HTMLElement).blur();
        setInboxSearch("");
        setShowInboxSearch(false);
      }
      if (e.keyCode === 70 && cmdControl) e.preventDefault();
      return;
    }

    if (
      e.keyCode === KeyCodes.TAB &&
      shouldPreserveNativeInboxTab(document.activeElement)
    ) {
      return;
    }

    if (isMbl && e.keyCode === KeyCodes.TAB) return;

    if (
      showCommands.show ||
      modalOpenOrCarouselExists ||
      document?.activeElement?.role === "dialog" ||
      document?.activeElement?.id === "modalButtons" ||
      document.activeElement?.tagName === "INPUT" ||
      document.activeElement?.id === "htc" ||
      classNamesToReturnFrom.includes(document?.activeElement?.className) ||
      document.activeElement?.id === "boardManager" ||
      isAIChatTiptapFocused
    )
      return;

    if (!isMbl && e.keyCode === 70 && cmdControl) {
      e.preventDefault();
      setShowInboxSearch(true);
      setTimeout(() => {
        document.getElementById("search-inbox-filter-input")?.focus();
      }, 0);
      return;
    }

    if (e.keyCode === KeyCodes.ESCAPE && !shouldPreventEscape) {
      router.back();
      queryClient.refetchQueries({
        queryKey: inboxConfig.navigation.queryKeys.inbox,
      });
    }

    if (e.keyCode === KeyCodes.Z && undoData.length > 0) {
      const firstUndoData = undoData[undoData.length - 1];
      undoHandler(firstUndoData, firstUndoData.id);
    }

    if (e.keyCode === KeyCodes.K && cmdControl) {
      e.preventDefault();
      toggleShowCommands();
    }

    if (e.keyCode === KeyCodes.G) {
      const now = new Date().getTime();
      lastgClick.current = now;
    }

    if (e.keyCode === KeyCodes.I) {
      const now = new Date().getTime();
      if (
        lastgClick.current &&
        now - lastgClick.current < inboxConfig.scroll.debounceGKeyMs
      ) {
        lastgClick.current = null;
        navigateTabs(inboxConfig.navigation.defaultSplitIndex);
      }
    }

    if (e.keyCode === KeyCodes.C) {
      const now = new Date().getTime();
      if (
        lastgClick.current &&
        now - lastgClick.current < inboxConfig.scroll.debounceGKeyMs
      ) {
        lastgClick.current = null;
        navigate("Calendar");
        return;
      }
    }

    if (e.keyCode === KeyCodes.D) {
      const now = new Date().getTime();
      if (
        lastgClick.current &&
        now - lastgClick.current < inboxConfig.scroll.debounceGKeyMs
      ) {
        lastgClick.current = null;
        navigate("Drafts");
        return;
      }
    }

    if (e.keyCode === KeyCodes.U) {
      const now = new Date().getTime();
      if (
        lastgClick.current &&
        now - lastgClick.current < inboxConfig.scroll.debounceGKeyMs
      ) {
        lastgClick.current = null;
        navigate("Scheduled");
        return;
      }
    }

    if (e.keyCode === KeyCodes.C && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      e.preventDefault();
      toggleCreateTask();
    }

    if (e.keyCode === KeyCodes.TAB) {
      e.preventDefault();

      let newValue;
      if (e.shiftKey) {
        newValue =
          globalFocus.currSplit !== 0
            ? globalFocus.currSplit - 1
            : _notificationsTQ?.structuredData?.data.length - 1;
      } else {
        newValue =
          globalFocus.currSplit !==
          _notificationsTQ?.structuredData?.data.length - 1
            ? globalFocus.currSplit + 1
            : 0;
      }

      navigateTabs(newValue);
    }
  };

  const navigateTabs = (newValue: number) => {
    document.getElementById(`tab-${newValue}`)?.scrollIntoView({
      behavior: inboxConfig.scroll.desktopBehavior,
      inline: "center",
      block: "center",
    });

    setGlobalFocus({ currSplit: newValue, currIdx: 0 });
    const tab = _notificationsTQ?.structuredData?.tabs?.[newValue];
    const isProjectSplit = tab?.projectId != null;
    const projectIdParam = isProjectSplit ? `&projectId=${tab.projectId}` : "";
    const tutorialParams = queryParams?.tutorial === "1" ? "&tutorial=1" : "";
    router.replace(
      `/inbox?split=${encodeURIComponent(tab.project)}${projectIdParam}${tutorialParams}`,
    );

    if (trigger !== undefined) setTrigger(undefined);
    setInitialIndexReset(0);
  };

  const updateUnseenNotification = async (notificationId: string) => {
    const notification = _notificationsTQ?.notifications.find(
      (item) => item.id === notificationId,
    );
    if (!notification) return;
    const cachePayload = updateInboxOptimistically({
      queryClient,
      queryKey: inboxDataQueryKey(currentUser.id),
      accountId: currentUser.id,
      mutation: {
        type: "set_seen",
        notificationId,
        seen: !notification.seen,
      },
    });
    if (!cachePayload) return;

    _setNotifications(cachePayload.structuredData.data);
  };

  const starTaskUpdateInCache = async (notification: INotification) => {
    const response = await starTask(
      notification.taskId,
      notification.projectId,
    );
    let content: ISavedContent[] = [];
    if (response.status === 200) {
      content.push({ ...response.data });
      toast(`Starred Task ${notification.task?.ticketNumber?.toUpperCase()}`);
    } else
      toast(`Unstarred Task ${notification.task?.ticketNumber?.toUpperCase()}`);
    const cachePayload = updateInboxOptimistically({
      queryClient,
      queryKey: inboxDataQueryKey(currentUser.id),
      accountId: currentUser.id,
      mutation: {
        type: "set_saved_content",
        notificationId: notification.id,
        savedContent: content,
      },
    });
    if (!cachePayload) return;
    _setNotifications(cachePayload.structuredData.data);
    await queryClient.invalidateQueries({
      queryKey: inboxDataQueryKey(currentUser.id),
      exact: true,
    });
  };

  const markAsDone = async (
    notification: INotification,
    index: number,
    mode: TRemoveFromInboxMode,
  ) => {
    return archiveNotificationGetter(notification, mode, undoHandler);
  };

  const undoHandler = async (data: any, toastId: string) => {
    await undoAction("UNDO_INBOX_ARCHIVE", data);
    const undoQueryKey = data.queryKey ?? inboxDataQueryKey(currentUser.id);
    await restoreInboxAfterUndo({
      queryClient,
      queryKey: undoQueryKey,
      accountId: currentUser.id,
      notification: data.notification,
      beforeNotificationId: data.beforeNotificationId,
      afterNotificationId: data.afterNotificationId,
    });
    toast.dismiss(toastId);
  };

  const toggleCreateTask = useCallback(() => {
    if (!visibleNotifications || visibleNotifications.length === 0)
      return toggleCreateTaskGlobally();
    if (
      !visibleNotifications[globalFocus.currSplit] ||
      visibleNotifications[globalFocus.currSplit].length === 0
    )
      return toggleCreateTaskGlobally();
    const task: ITask =
      visibleNotifications[globalFocus.currSplit][globalFocus.currIdx].task;
    toggleCreateTaskGlobally({
      sectionId: task.sectionId!,
      sectionTitle: task.section,
      position: "top",
      projectId:
        visibleNotifications[globalFocus.currSplit][globalFocus.currIdx]
          .projectId,
    });
  }, [_notifications, globalFocus, visibleNotifications]);

  const createSubTask = useCallback(() => {
    if (!_notifications) return;
    if (!_notifications[globalFocus.currIdx]) return;
    const task: ITask = _notifications[globalFocus.currIdx].task;
    toggleCreateTaskGlobally({
      sectionId: task.sectionId!,
      sectionTitle: task.section,
      position: "top",
      parentTask: {
        title: task.title,
        id: task.id,
        ticketNumber: task.ticketNumber,
      },
    });
  }, [_notifications, globalFocus]);

  const htcCallbackHandler = (payload: any, mode: string) => {
    if (mode === "CreateSubTask") {
      createSubTask();
    }
  };

  useEffect(() => {
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [
    agentChatKeys,
    lastgClick.current,
    ,
    _selectedInbox,
    globalFocus.currSplit,
    showShortucts,
    showCommands.show,
    undoData,
    globalFocus,
    trigger,
    toggleCreateTask,
  ]);

  const prevInboxSearchRef = useRef(inboxSearch);
  useEffect(() => {
    if (prevInboxSearchRef.current !== inboxSearch) {
      prevInboxSearchRef.current = inboxSearch;
      setGlobalFocus((prev) => ({ ...prev, currIdx: 0 }));
      return;
    }
    if (!visibleNotifications || !inboxSearch.trim()) return;
    setGlobalFocus((prev) => {
      const maxIdx = Math.max(
        0,
        (visibleNotifications[prev.currSplit]?.length ?? 1) - 1,
      );
      return prev.currIdx > maxIdx ? { ...prev, currIdx: maxIdx } : prev;
    });
  }, [inboxSearch, visibleNotifications, setGlobalFocus]);

  const initialScroll = async () => {
    if (visibleNotifications) {
      if (!visibleNotifications[globalFocus.currSplit])
        setGlobalFocus({
          currSplit: inboxConfig.navigation.defaultSplitIndex,
          currIdx: 0,
        });
      const notificationId =
        visibleNotifications[globalFocus.currSplit][initialIndexReset]?.id;
      const element = document.getElementById(`inbox-${notificationId}`);
      if (element) {
        if (window.innerWidth < 760) {
          element.scrollIntoView({
            block: "center",
            behavior: inboxConfig.scroll.mobileBehavior,
          });
        } else {
          element.scrollIntoView({
            block: "center",
            behavior: inboxConfig.scroll.desktopBehavior,
          });
        }
      }
    }
  };

  const lastFocusedNotificationId = useRef<string | null>(null);

  const newCommentsHandler = () => {
    try {
      const splits = _notificationsTQ?.structuredData?.data;
      let effectiveSplit = globalFocus?.currSplit ?? 0;

      if (splits && !splits[effectiveSplit]) {
        effectiveSplit = inboxConfig.navigation.defaultSplitIndex;
        setGlobalFocus({ currSplit: effectiveSplit, currIdx: 0 });
      } else if (trigger === "ShowAll" && splits) {
        effectiveSplit = splits.length - 1;
        setGlobalFocus({ currSplit: effectiveSplit, currIdx: 0 });
      }

      _setNotifications(_notificationsTQ?.structuredData?.data);
      setNotifications(_notificationsTQ?.structuredData?.data[0]);
      _notificationsTQ?.structuredData?.data[0] &&
        _notificationsTQ?.structuredData?.data[0][globalFocus.currIdx ?? 0] &&
        setSelectedInbox(
          _notificationsTQ?.structuredData?.data[0][globalFocus.currIdx ?? 0],
        );

      const focusedNotification =
        splits?.[effectiveSplit]?.[globalFocus.currIdx ?? 0];
      const focusedNotificationId = focusedNotification
        ? String(focusedNotification.id)
        : null;
      const previousFocusedNotificationId = lastFocusedNotificationId.current;
      lastFocusedNotificationId.current = focusedNotificationId;
      const focusedRowStillListed =
        previousFocusedNotificationId !== null &&
        splits?.[effectiveSplit]?.some(
          (notification) => String(notification.id) === previousFocusedNotificationId,
        ) === true;

      const inboxElement = focusedNotificationId
        ? document.getElementById(`inbox-${focusedNotificationId}`)
        : null;
      const focusScroll = resolveInboxFocusScroll({
        keepsScroll: inboxKeepsScroll,
        focusedRowStillListed,
      });
      if (!focusScroll.scroll) return;
      if (!inboxElement)
        document.getElementById(`tab-${effectiveSplit}`)?.scrollIntoView({
          behavior: "instant" as ScrollBehavior,
          inline: "center",
          block: focusScroll.block,
        });
      else {
        inboxElement.scrollIntoView({
          behavior: "instant" as ScrollBehavior,
          block: focusScroll.block,
        });
      }
    } catch (error) {
      console.log("🚀 ~ newCommentsHandler ~ error:", error);
    }
  };

  const initialDocumentRows = useRef(inboxDocument?.data.payload.structuredData.data);
  useEffect(() => {
    if (initialDocumentRows.current === _notificationsTQ?.structuredData?.data && inboxDocument) return;
    initialDocumentRows.current = undefined;
    newCommentsHandler();
  }, [_notificationsTQ?.structuredData?.data, trigger, inboxKeepsScroll]);

  useEffect(() => {
    if (window.location.pathname.startsWith("/detail/") && window.history.state?.cachedTaskDetail) return;
    const tabs = _notificationsTQ?.structuredData?.tabs ?? [];
    const initialSplitIndex = getInitialInboxSplitIndex({
      tabs,
      split: preselectedSplit,
      projectId: preselectedProject,
      urlSelectionProcessed: preselectedSplitProcessed.current,
      defaultSelectionProcessed: initialResetToFirstDone.current,
    });
    if (initialSplitIndex === null) return;

    if (preselectedProject || preselectedSplit) {
      preselectedSplitProcessed.current = true;
    } else {
      initialResetToFirstDone.current = true;
    }
    navigateTabs(initialSplitIndex);
  }, [
    _notificationsTQ?.structuredData?.tabs,
    preselectedProject,
    preselectedSplit,
  ]);

  const handleBulkArchive = async (selectedNotifications: INotification[]) => {
    await bulkArchiveNotifications(
      selectedNotifications,
      "Notification",
      bulkUndoHandler,
    );
  };

  const bulkUndoHandler = async (data: any, toastId: string) => {
    await undoAction("UNDO_INBOX_ARCHIVE", data);
    queryClient.refetchQueries({ queryKey: inboxConfig.undo.queryKey });
    toast.dismiss(toastId);
  };
  const { isInboxZero } = useInboxZeroStyling();
  const splitRows = _notificationsTQ?.structuredData?.data ?? inboxDocument?.data.payload.structuredData.data ?? [];
  const splitLengths = splitRows.map((rows) => rows.length);
  const unsavedCommentDrafts = drafts.filter((draft) => draft.type === "Comment" && draft.saved !== true).length;
  const activeSplit = _notificationsTQ?.structuredData?.tabs[globalFocus.currSplit]?.project;
  const canArchiveSafe = archiveSafeEnabled &&
    (activeSplit === "Updates" || activeSplit === "Important" || activeSplit === "Agents");
  const archiveSafeAction = canArchiveSafe ? (
      <button
        type="button"
        className={`shrink-0 rounded px-3 text-dense text-text-light-gray hover:bg-hover-active ${isMbl ? "min-h-[44px]" : "min-h-8"}`}
        onClick={() => setArchiveSafeRules({
          ...DEFAULT_INBOX_ZERO_RULES,
          safeUpdates: {
            taskIds: (_notificationsTQ?.structuredData?.data[globalFocus.currSplit] ?? [])
              .flatMap((notification) => notification.taskId == null ? [] : [notification.taskId]),
            agentOnly: activeSplit !== "Updates",
          },
        })}
      >
        Archive safe
      </button>
  ) : null;

  return (
    <>
      <FirstScreenMobileChrome currentUser={currentUser} />
      {archiveSafeEnabled && archiveSafeRules && (
        <InboxZeroSheet initialRules={archiveSafeRules} onClose={() => setArchiveSafeRules(null)} />
      )}
      <input
        ref={commandFocusProxy}
        id="inbox-command-focus-proxy"
        type="search"
        inputMode="search"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        tabIndex={-1}
        aria-label="Command search"
        className="fixed left-0 top-0 h-px w-px opacity-0 pointer-events-none text-[16px]"
        onKeyDown={(event) => {
          if (event.key === "Escape" || (event.key.toLowerCase() === "k" &&
            ((isApple && event.metaKey) || (!isApple && event.ctrlKey)))) {
            event.preventDefault();
            setShowCommands((prev) => ({ ...prev, show: false }));
          }
        }}
      />
      <span
        aria-hidden="true"
        className="hidden"
        data-tutorial-inbox-loaded={
          notificationsQuery.isFetched && notificationsQuery.isSuccess
            ? "true"
            : "false"
        }
      />
      {appShellRailOn && (
        <AppShellRail
          variant="global"
          currentUser={currentUser}
          notificationsCount={_notificationsTQ?.notifications?.length ?? 0}
          notificationsUnseen={
            _notificationsTQ?.notifications?.filter(
              (notification: INotification) => !notification.seen,
            ).length ?? 0
          }
        />
      )}
      <div
        className={`fixed inset-0 z-0 transition-all duration-700 ease-in-out ${
          isInboxZero ? "opacity-100" : "opacity-0 pointer-events-none"
        }`}
      >
        <InboxZeroState className="w-full h-full" showContent={true} />
      </div>

      <div className="inbox_header hidden sm:visible bg-transparent">
        <h1
          className="pb-1 pl-4 block sm:hidden z-10"
          style={{ fontSize: "1.2rem", fontWeight: "500" }}
        >
          Comments
        </h1>
      </div>
      <BulkSelectionProvider
        handleBulkArchive={handleBulkArchive}
        resetSelectionKey={inboxSearch.trim()}
        allItems={
          visibleNotifications
            ?.flatMap((inner) => inner.flatMap((n) => n))
            .filter(
              (notification) =>
                bulkBlockedInbox || (!notification.waitingOnSynthetic &&
                !String(notification.id).startsWith("-")),
            )
            .reduce((acc: INotification[], curr) => {
              if (!acc.some((item) => item.id === curr.id)) acc.push(curr);
              return acc;
            }, []) ?? []
        }
      >
        <div
          className={`flex items-center justify-center flex-col w-full min-h-fit transition-all duration-200 ease-in-out ${appShellRailOn ? "pl-[var(--app-shell-rail-w,48px)] " : ""}${
            isInboxZero ? "bg-transparent" : "bg-taskDetailPage"
          }`}
        >
          <div
            data-testid="inbox-panel"
            className={`search_inbox_container min-h-screen inbox_tag_mobile_view ${
              appShellRailOn
                ? "pb-[calc(var(--quick-tips-h,0px)+12px)]"
                : "pb-9"
            } flex flex-col items-start transition-all duration-200 ease-in-out ${
              isInboxZero || appShellRailOn
                ? "bg-transparent"
                : "bg-containerBackground"
            }`}
          >
            <SplitTabsUnlessInboxZero
              isInboxZero={isInboxZero}
              splitLengths={splitLengths}
              unsavedCommentDrafts={unsavedCommentDrafts}
            >
            <SplitTitlesContainer
              contentGap={appShellRailOn && !isInboxZero}
              narrowLayout={narrowInboxTabs}
              hidden={narrowInboxTabs && isMbl}
              SelectedCount={showSelectedCount ? InboxSelectedCount : null}
              trailingAction={archiveSafeEnabled ? archiveSafeAction : null}
            >
              {_notificationsTQ?.structuredData?.tabs.map(
                (tab: InboxTabMeta, index: number, tabs: InboxTabMeta[]) => (
                  <SplitTitle
                    isSelected={globalFocus.currSplit !== index}
                    onClick={() => navigateTabs(index)}
                    key={tab.project?.toString()}
                    tab={tab}
                    trailingAction={
                      !isMbl && index === tabs.length - 1 ? (
                        <span
                          role="button"
                          tabIndex={0}
                          aria-label="Manage inbox splits"
                          onClick={(event) => {
                            event.stopPropagation();
                            setShowManageSplits(true);
                          }}
                          className="group relative flex shrink-0 items-center justify-center self-center px-1 text-text-light-gray pills-gear"
                        >
                          <Settings2 size={14} strokeWidth={1.75} />
                          <Tooltip
                            text="Manage inbox splits"
                            left={-35}
                            bottom={-34}
                            keyCombination={[]}
                          />
                        </span>
                      ) : undefined
                    }
                  />
                ),
              )}
            </SplitTitlesContainer>
            </SplitTabsUnlessInboxZero>

            <div
              className={
                appShellRailOn && !isInboxZero
                  ? `inbox-split-panel mx-[12px] flex min-h-0 w-[calc(100%-24px)] flex-1 flex-col overflow-hidden ${rowFill ? "rounded" : "rounded-md"} bg-containerBackground shadow-md`
                  : "contents"
              }
            >
              {showInboxSearch && (
                <div className="mx-4 mt-3 flex items-center justify-center gap-2 self-start border-b border-light-black-border-1 bg-inherit p-2 font-normal text-meta text-header-text outline-none">
                  <Search size={14} strokeWidth={1.75} />
                  <input
                    autoFocus
                    className="bg-transparent text-white-black outline-none"
                    id="search-inbox-filter-input"
                    value={inboxSearch}
                    placeholder="Find in view…"
                    onChange={(e) => setInboxSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") e.preventDefault();
                    }}
                  />
                  <X
                    className="cursor-pointer"
                    size={16}
                    strokeWidth={1.75}
                    onClick={() => {
                      setInboxSearch("");
                      setShowInboxSearch(false);
                    }}
                  />
                </div>
              )}
              <InboxNotifyNudge />
              {visibleNotifications?.map((notification, index) => (
                <>
                  <InboxSplit
                    key={`split-${globalFocus.currSplit}`}
                    updateNotification={updateUnseenNotification}
                    onLoadCallback={initialScroll}
                    onContentReady={
                      notificationsQuery.isFetched && notificationsQuery.isSuccess &&
                      __notifications === _notificationsTQ?.structuredData?.data
                        ? onInboxContentReady
                        : undefined
                    }
                    selectedReset={_selectedInbox}
                    originProject={originProject}
                    value={globalFocus.currSplit}
                    index={index}
                    selectedSplit={
                      _notificationsTQ?.structuredData?.tabs[
                        globalFocus.currSplit
                      ]?.project ?? ""
                    }
                    _notifications={notification}
                    initialFocus={initialIndexReset}
                    resumesPosition={shouldResumeInboxRow({
                      resumes: inboxOpening.resumes,
                      openingTab,
                      currentTab: inboxTab,
                    })}
                    markAsDone={markAsDone}
                    starTaskUpdateInCache={starTaskUpdateInCache}
                    appShellRail={appShellRailOn}
                    reducedSearchActive={inboxSearch.trim().length > 0}
                    draftSearchQuery={inboxSearch}
                  />
                </>
              ))}
            </div>
            <SplitTabsUnlessInboxZero
              isInboxZero={isInboxZero}
              splitLengths={splitLengths}
              unsavedCommentDrafts={unsavedCommentDrafts}
            >
            {!isMbl && !narrowInboxTabs && (
              <div
                className={`flex inbox_footer @md:hidden no-scrollbar scrollbar-none  @md:gap-8 w-100 ${
                  isInboxZero ? "bg-transparent" : "bg-hoverCardBackground"
                }  h-20 @md:h-8 inbox_title`}
              >
                {_notificationsTQ?.structuredData?.tabs.map(
                  (
                    tab: {
                      project: any;
                      idx: number;
                      length: number;
                      hasUnseen: boolean;
                    },
                    index: number,
                  ) => (
                    <SplitTitle
                      isSelected={globalFocus.currSplit !== index}
                      onClick={() => navigateTabs(index)}
                      key={tab.project?.toString()}
                      tab={tab}
                    />
                  ),
                )}
              </div>
            )}
            </SplitTabsUnlessInboxZero>
            <SplitTabsUnlessInboxZero
              isInboxZero={isInboxZero}
              splitLengths={splitLengths}
              unsavedCommentDrafts={unsavedCommentDrafts}
            >
            {isMbl && (
              <MobileInboxSplitDock
                tabs={_notificationsTQ?.structuredData?.tabs ?? []}
                activeIndex={globalFocus.currSplit}
                onSelect={navigateTabs}
                trailingAction={archiveSafeEnabled ? archiveSafeAction : null}
              />
            )}
            </SplitTabsUnlessInboxZero>
          </div>
          {!isMbl && (
            <Link
              href={homepageRouter}
              style={{
                zIndex: 101,
                position: "fixed",
                bottom: 110,
                right: 16,
                borderRadius: 20,
                justifyContent: "center",
              }}
              className={`absolute @md:hidden cursor-pointer shadow-customshadow-2 flex w-fit px-3  py-[2px] h-fit gap-2  items-center bg-modalBackground text-[#8E9093] `}
            >
              <Image src={Goback} alt="icon" width={28} height={28} />
              <span>Back</span>
            </Link>
          )}
        </div>
        {showCommands.show && HypertasksCommands && (
          <HypertasksCommands
            callbackHandler={htcCallbackHandler}
            focusProxy={commandFocusProxy}
          />
        )}
      </BulkSelectionProvider>
      {showManageSplits && (
        <ManageSplitsModal
          userId={currentUser.id}
          onClose={() => setShowManageSplits(false)}
          splitsNoImportant={_notificationsTQ?.splitsNoImportant ?? []}
          tabs={_notificationsTQ?.structuredData?.tabs ?? []}
        />
      )}
    </>
  );
};

export default Inbox;

const SplitTabsUnlessInboxZero = ({
  isInboxZero,
  splitLengths,
  unsavedCommentDrafts,
  children,
}: {
  isInboxZero: boolean;
  splitLengths: readonly number[];
  unsavedCommentDrafts: number;
  children?: ReactNode;
}) => {
  const hideInboxZeroTabs = useFlag(HTPR_9071_INBOX_ZERO_IMAGE_FLAG);
  if (hidesInboxZeroSplitTabs({ enabled: hideInboxZeroTabs, isInboxZero, splitLengths, unsavedCommentDrafts })) return null;
  return children;
};

interface IProps {
  children?: ReactNode;
  contentGap?: boolean;
  narrowLayout?: boolean;
  hidden?: boolean;
  SelectedCount?: typeof InboxSelectedCount | null;
  trailingAction?: ReactNode;
}
const SplitTitlesContainer: FC<IProps> = ({
  children,
  contentGap = false,
  narrowLayout = false,
  hidden = false,
  SelectedCount = null,
  trailingAction,
}) => {
  const overflowEnabled = useFlag("htpr-9080-split-overflow");
  const { data: preferences } = useGetUserPreferences();
  const overflowHidden = overflowEnabled && preferences?.inboxSplitsOverflowHidden === true;
  const [globalFocus] = useRecoilState(globalNotificationFocusAtom);
  const tabsRef = useRef<HTMLDivElement>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);
  const barRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const row = tabsRef.current;
    if (!overflowHidden || !row) return;
    const updateArrows = () => {
      setCanScrollLeft(row.scrollLeft > 1);
      setCanScrollRight(row.scrollLeft + row.clientWidth < row.scrollWidth - 1);
    };
    const revealSelected = () => {
      const selected = row.children[globalFocus.currSplit];
      if (selected instanceof HTMLElement) {
        const bounds = row.getBoundingClientRect();
        const tabBounds = selected.getBoundingClientRect();
        if (tabBounds.left < bounds.left) row.scrollLeft += tabBounds.left - bounds.left;
        else if (tabBounds.right > bounds.right) row.scrollLeft += tabBounds.right - bounds.right;
      }
      updateArrows();
    };
    revealSelected();
    const observer = new ResizeObserver(revealSelected);
    observer.observe(row);
    for (const child of row.children) observer.observe(child);
    row.addEventListener("scroll", updateArrows, { passive: true });
    return () => {
      observer.disconnect();
      row.removeEventListener("scroll", updateArrows);
    };
  }, [overflowHidden, globalFocus.currSplit, children]);
  const [listScrolled, setListScrolled] = useState(false);

  useEffect(() => {
    const onScroll = (event: Event) => {
      const target = event.target;
      const bar = barRef.current;
      if (!bar || target === bar) return;
      if (target instanceof Document) {
        setListScrolled(window.scrollY > 0);
        return;
      }
      if (target instanceof HTMLElement && (target.contains(bar) || target.matches('[data-testid="inbox-list"]'))) {
        setListScrolled(target.scrollTop > 0);
      }
    };
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => document.removeEventListener("scroll", onScroll, { capture: true });
  }, []);

  return (
    <div
      ref={barRef}
      className={`inbox-text-left sticky top-0 z-sticky ${contentGap ? "bg-taskDetailPage" : "bg-containerBackground"} ${
        listScrolled ? "shadow-[0_1px_0_0_var(--border-light-gray-thin)]" : ""
      } ${hidden ? "hidden" : narrowLayout ? "flex" : "hidden @md:flex"} items-baseline pr-[16px] pt-4 ${
        contentGap ? "mx-[12px] w-[calc(100%-24px)] pb-4" : "w-full"
      } responsive-inbox-padding ${narrowLayout ? "gap-[9px]" : "@md:gap-[9px]"} h-full inbox_title overflow-x-auto scrollbar-none no-scrollbar`}
    >
      {overflowHidden && (canScrollLeft || canScrollRight) && (
        <button
          type="button"
          aria-label="Scroll splits left"
          disabled={!canScrollLeft}
          className="shrink-0 rounded-[4px] border border-border-light-gray-thin bg-containerBackground p-1 text-text-light-gray disabled:opacity-30"
          onClick={() => tabsRef.current?.scrollBy({ left: -Math.max(160, tabsRef.current.clientWidth * 0.75), behavior: "smooth" })}
        >
          <ChevronLeft size={14} />
        </button>
      )}
      <div
        ref={tabsRef}
        data-testid="inbox-split-titles"
        className={`pills-row group relative flex min-h-8 grow items-center gap-[9px] ${overflowHidden ? "min-w-0 flex-1 flex-nowrap overflow-x-auto scrollbar-none [&>div]:shrink-0" : "flex-wrap"}`}
      >
        {children}
      </div>
      {overflowHidden && (canScrollLeft || canScrollRight) && (
        <button
          type="button"
          aria-label="Scroll splits right"
          disabled={!canScrollRight}
          className="shrink-0 rounded-[4px] border border-border-light-gray-thin bg-containerBackground p-1 text-text-light-gray disabled:opacity-30"
          onClick={() => tabsRef.current?.scrollBy({ left: Math.max(160, tabsRef.current.clientWidth * 0.75), behavior: "smooth" })}
        >
          <ChevronRight size={14} />
        </button>
      )}
      {trailingAction}
      <ButtonGroup SelectedCount={SelectedCount} />
    </div>
  );
};

const ButtonGroup = ({
  SelectedCount,
}: {
  SelectedCount: typeof InboxSelectedCount | null;
}) => {
  const { selectedIdsArray, handleBulkArchive } = useBulkSelectionContext();

  return (
    <div className="flex items-center gap-2">
      {SelectedCount && <SelectedCount count={selectedIdsArray.length} />}
      <div
        className={`transition-all duration-75 ${
          selectedIdsArray.length > 0 ? "flex items-center gap-2" : "hidden"
        }`}
      >
        <button
          className="relative group"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            handleBulkArchive();
          }}
        >
          <Tooltip
            left={inboxConfig.tooltipOffsets.bulkArchive.left}
            bottom={inboxConfig.tooltipOffsets.bulkArchive.bottom}
            text={`Remove all ${selectedIdsArray.length} selected messages`}
            keyCombination={inboxConfig.keybindings.archiveSelected}
          />
          <ArchiveNotificationIcon
            height={inboxConfig.bulkSelectIconSize}
            width={inboxConfig.bulkSelectIconSize}
            show={true}
          />
        </button>

        <div className="relative group">
          <Tooltip
            left={inboxConfig.tooltipOffsets.bulkReminder.left}
            bottom={inboxConfig.tooltipOffsets.bulkReminder.bottom}
            text={`Set reminder for ${selectedIdsArray.length} selected messages`}
            keyCombination={inboxConfig.keybindings.remindSelected}
          />
          <RemindMeInbox
            height={inboxConfig.bulkSelectIconSize}
            width={inboxConfig.bulkSelectIconSize}
            show={true}
            mode="Bulk"
            shouldShowToolTip={false}
          />
        </div>
      </div>

      <GuestAuthLinks />
    </div>
  );
};
