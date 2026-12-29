"use client";

import NotificationRow, { AgentBoardAccessDecision , Seen } from "../NotificationRow";

import { HTPR_7582_AGENT_ACCESS_REQUEST_FLAG } from "@/lib/flags/definitions/htpr-7582-agent-access-request";

import { useFirstScreenSurface } from "@/lib/firstScreen/SurfaceContext";
import { NEEDS_YOU_SPLIT } from "@/lib/inbox/needsYou";
import type { INotification } from "@/models/model";
import type { ProjectId } from "@/lib/ids";
import { useRouter } from "next/navigation";
import { ReactNode, useContext, useEffect, useRef, useState } from "react";
import { useRecoilState } from "@/lib/state";
import {
  showCommandsAtom,
  tasksPlayListAtom,
  globalNotificationFocusAtom,
  currentProjectAtom,
} from "@/store";
import Link from "next/link";
import { NotificationProvider } from "@/lib/contexts/NotificationContext";
import dynamic from "next/dynamic";
const RemindMeComponent = dynamic(() => import("@/components/Modals/RemindMe/RemindMeComponent"));
import SwipeableNotificationRow from "./SwipeableNotificationRow";
import {
  type InboxKeyboardTimelineRow, type InboxSplitProps,
  commentIdHash, isSyntheticWaitingRow, mentionedCommentHash,
  rowCheckboxStateClasses, rowStateClasses, ticketFromInbox, toSubtaskLinkingInfo,
} from "./inboxSplitHelpers";
import {
  useInboxSplitBulkActions, useInboxSplitInteractions,
  useInboxSplitKeyboardController, useInboxSplitKeyboardListeners,
  useInboxSplitSync,
} from "./useInboxSplitInteractions";
import { MobileViewContext } from "@/lib/contexts/mobileContext";

import {
  returnIfModalOrInputActive,
  scrollToCenterIfNearBottom,
  scrollToCenterIfNearTop,
} from "@/utils/helperFunctions/helperFunctions";
import { useQueryClient } from "@tanstack/react-query";
import { useDeviceContext } from "@/lib/contexts/deviceContext";
import SubtaskLinkingModal from "@/components/Modals/SubtaskLinkingModal/SubtaskLinking";

import useCurrentUser from "@/hooks/General/useCurrentUserCheckFromCookies";
import { useProjectQuery } from "@/hooks/General/useProjectQuery";
import { useFlag } from "@/hooks/useFlag";
import useHypertasksNavigate from "@/hooks/MultiPages/Route/useHypertasksNavigate";
import { KeyCodes } from "@/lib/constants/keyboard-handler";
import SelectionCheckbox from "@/components/Common/selection-checkbox";
import { useBulkSelectionContext } from "@/lib/contexts/Inbox/BulkSelectionContext";
import { decisionsSplitName, inboxConfig } from "@/lib/configs/inbox.config";
import { withDecisionCommentAnchor } from "@/lib/inboxDecisions";
import { cn } from "@/utils/undoActions/helperFuncs";
import { useInboxZero } from "@/lib/contexts/InboxZeroContext";
import { getInboxDocument } from "@/lib/firstScreen/inboxDocument";
import { useGetUserPreferences } from "@/hooks/General/useGetUserPreferences";
import InboxDraftRow from "@/components/notifications/InboxDraftRow";
import Tooltip from "@/components/Common/Tooltip";
import { getAdjacentInboxKeyboardRow } from "@/lib/inboxKeyboardNavigation";
import { notifyError } from "@/lib/errors/userError";
import { buildInboxTasksPlaylist } from "@/lib/inbox/inboxTasksPlaylist";

const classNamesToReturnFrom = ["modal-open", "ProseMirror ProseMirror-focused", undefined];

const MaybeSwipeable = ({
  enabled,
  onArchive,
  onSnooze,
  children,
}: {
  enabled: boolean;
  onArchive: () => void;
  onSnooze: () => void;
  children: ReactNode;
}) =>
  enabled ? (
    <SwipeableNotificationRow onArchive={onArchive} onSnooze={onSnooze}>
      {children}
    </SwipeableNotificationRow>
  ) : (
    <>{children}</>
  );

const InboxSplit = ({
  onContentReady,
  selectedReset,
  _notifications,
  value,
  updateNotification,
  markAsDone,
  index,
  initialFocus,
  resumesPosition = false,
  starTaskUpdateInCache,
  selectedSplit,
  disableRowButtons = false,
  disableBulkActions = false,
  disableNotificationSideEffects = false,
  disableInboxFlow = false,
  appShellRail = false,
  reducedSearchActive = false,
  queryKey,
  draftSearchQuery = "",
}: InboxSplitProps) => {
  const snapshot = useFirstScreenSurface();
  const inboxDocument = getInboxDocument(snapshot, snapshot?.scope.accountId ?? 0);
  const isMbl = useContext(MobileViewContext);
  const [snoozeTarget, setSnoozeTarget] = useState<INotification | null>(null);
  const [globalFocus, setGlobalFocus] = useRecoilState(globalNotificationFocusAtom);
  const [activeKeyboardRowKey, setActiveKeyboardRowKey] = useState<string | null>(null);
  const keyboardNavigationStarted = useRef(resumesPosition);
  const { goToProjectShortcut } = useProjectQuery();
  const queryClient = useQueryClient();
  const [showCommands, ____] = useRecoilState(showCommandsAtom);
  const [_, setTasksPlayList] = useRecoilState(tasksPlayListAtom);
  const [currentProject, _____] = useRecoilState(currentProjectAtom);
  const boardAccessDecisions = useFlag(HTPR_7582_AGENT_ACCESS_REQUEST_FLAG);
  const boardAccessDecisionCard = boardAccessDecisions ? <AgentBoardAccessDecision /> : null;
  const [showSubtaskLinkingModal, setShowSubtaskLinkingModal] = useState<boolean>(false);
  const currentUser = useCurrentUser() ?? inboxDocument?.data.user;
  const rankedSplit = false;
  let decisionCommentLinks = false;
  decisionCommentLinks = selectedSplit === decisionsSplitName;
  const { navigate, navigateToTask } = useHypertasksNavigate();
  const taskRef = useRef<HTMLDivElement>(null);
  const activeSplitRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (value === index) onContentReady?.();
  }, [value, index, onContentReady]);
  const router = useRouter();
  const isApple = useDeviceContext();
  const lastgClick = useRef<number | null>(null);
  const { controller, handleKeyUp } = useInboxSplitKeyboardController();
  const { data: userPreferences, dataUpdatedAt: preferencesUpdatedAt } = useGetUserPreferences();
  const { handleBulkArchive, selectedIdsArray } = useBulkSelectionContext();
  const { setIsInboxZero } = useInboxZero();
  const {
    activeDrafts, groupedInboxEntries, keyboardRows, selectedKeyboardRow,
    selectedKeyboardNotificationIndex, selectAllGroupKey, openDraft, markSeenOnOpen, markUnseen,
    currentHoveredDiv, debounceTimeout, prefetchHoverTimeout, clearPrefetchHoverTimeout,
    handleMouseLeave, handleTouchStart, updateInView, prefetchInboxTaskDetail,
  } = useInboxSplitInteractions({
    notifications: _notifications, value, index, selectedReset, initialFocus,
    selectedSplit, draftSearchQuery, snapshot,
    showBoardAccessRequests: boardAccessDecisions, ranked: rankedSplit,
    currentFocusIndex: globalFocus.currIdx, activeKeyboardRowKey, resumesPosition,
    queryClient, queryKey, currentUserId: currentUser?.id, setTasksPlayList,
    navigateToTask, taskRef,
  });

  const focusKeyboardRow = (
    row: InboxKeyboardTimelineRow,
    direction?: -1 | 1 | "boundary",
  ) => {
    setActiveKeyboardRowKey(row.key);
    keyboardNavigationStarted.current = true;
    if (row.item.kind === "notification") {
      const notificationIndex = row.item.notificationIndex;
      setGlobalFocus((previous) => ({ ...previous, currIdx: notificationIndex }));
    }
    const activeElement = activeSplitRef.current?.querySelector<HTMLElement>(
      `[id="${row.domId}"]`,
    );
    if (activeElement && direction === -1) {
      scrollToCenterIfNearTop(activeElement);
    } else if (activeElement && direction === 1) {
      scrollToCenterIfNearBottom(activeElement);
    } else if (activeElement && direction === "boundary") {
      activeElement.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  };

  const isSplitSelected = _notifications.every(({ id }) => selectedIdsArray.includes(parseInt(id)));
  const renderSelectAllControl = () =>
    selectedIdsArray.length > 0 ? (
      <>
        <SelectionCheckbox
          className="!border-white-black mr-2"
          alwaysVisible
          isChecked={_notifications.length > 0 && isSplitSelected}
          onClick={() => (isSplitSelected ? clearSelection() : selectAll())}
        />
        <Tooltip
          shouldReAdjustToViewport
          left={inboxConfig.tooltipOffsets.selectAll.left}
          bottom={inboxConfig.tooltipOffsets.selectAll.bottom}
          text="Select all from here"
          keyCombination={inboxConfig.keybindings.selectAll(isApple)}
        />
        <Tooltip
          shouldReAdjustToViewport
          left={inboxConfig.tooltipOffsets.selectAllGlobal.left}
          bottom={inboxConfig.tooltipOffsets.selectAllGlobal.bottom}
          text="Select all"
          keyCombination={inboxConfig.keybindings.selectAllGlobal(isApple)}
        />
      </>
    ) : null;

  const isActiveSplit = value === index;
  const rowContentClass = appShellRail ? "min-w-0 flex-1" : "w-full";
  useInboxSplitSync({
    isActiveSplit, activeKeyboardRowKey, selectedKeyboardRowKey: selectedKeyboardRow?.key ?? null,
    selectedKeyboardNotificationIndex, currentFocusIndex: globalFocus.currIdx,
    setActiveKeyboardRowKey, setGlobalFocus, notificationsCount: _notifications.length,
    activeDraftsCount: activeDrafts.length, reducedSearchActive, setIsInboxZero,
  });

  const toggleSubtaskLinking = () => {
    if (selectedKeyboardRow?.item.kind !== "notification" || !selectedKeyboardRow.item.notification.task) return;
    setShowSubtaskLinkingModal((prev) => !prev);
  };
  const {
    selectedIds, selectedCount, selectAll, clearSelection, toggleSelection,
    handleKeyDown: bulkHandleKeyDown,
  } = useInboxSplitBulkActions({
    notifications: _notifications, handleBulkArchive,
    enableKeyboardShortcuts: value === index && !disableBulkActions,
  });

  const handleKeyDown = async (e: KeyboardEvent) => {
    if (value !== index) return;
    if (
      e.target instanceof Element &&
      (e.target.closest('[data-inbox-draft-control="true"]') ||
        e.target.closest('[data-inbox-decision-control="true"]'))
    ) {
      return;
    }
    var cmdControl = (isApple && e.metaKey) || (!isApple && e.ctrlKey);
    if (controller[e.keyCode]) {
      controller[e.keyCode].pressed = true;
    }
    const bulkResult =
      selectedKeyboardNotificationIndex === null
        ? undefined
        : bulkHandleKeyDown(e, selectedKeyboardNotificationIndex);

    if (e.defaultPrevented) {
      if (
        bulkResult?.newFocusIndex !== undefined &&
        bulkResult.newFocusIndex !== null
      ) {
        const targetRow = keyboardRows.find(
          (row) =>
            row.item.kind === "notification" &&
            row.item.notificationIndex === bulkResult.newFocusIndex,
        );
        if (targetRow) focusKeyboardRow(targetRow);
        return;
      }
    }
    const keyTarget = e.target instanceof Element ? e.target : null;
    const activeEl = document?.activeElement;
    if (
      keyTarget?.closest("input, textarea, select, [contenteditable]") || returnIfModalOrInputActive() ||
      showCommands.show || activeEl?.role === "dialog" || activeEl?.id === "modalButtons" ||
      activeEl?.tagName === "INPUT" || activeEl?.id === "htc" || activeEl?.id === "boardManager" ||
      classNamesToReturnFrom.includes(activeEl?.className)
    )
      return;

    const gSequenceActive = () => {
      const now = new Date().getTime();
      return (
        lastgClick.current &&
        now - lastgClick.current < inboxConfig.interactions.keyboard.gKeyDelayMs
      );
    };

    if (
      controller[KeyCodes.G]?.pressed &&
      e.keyCode === KeyCodes.G &&
      gSequenceActive()
    ) {
      lastgClick.current = null;
      e.preventDefault();
      const targetRow = keyboardRows[e.shiftKey ? keyboardRows.length - 1 : 0];
      if (targetRow) focusKeyboardRow(targetRow, "boundary");
      return;
    }

    if (
      controller[KeyCodes.T]?.pressed &&
      e.keyCode === KeyCodes.T &&
      gSequenceActive()
    ) {
      lastgClick.current = null;
      const focusedProjectId =
        selectedKeyboardRow?.item.kind === "draft"
          ? selectedKeyboardRow.item.draft.task.projectId
          : selectedKeyboardRow?.item.notification.projectId;
      if (!focusedProjectId || focusedProjectId === currentProject?.id)
        router.push("/");
      else goToProjectShortcut(focusedProjectId, true);
      return;
    }

    if (
      controller[KeyCodes.D]?.pressed &&
      e.keyCode === KeyCodes.D &&
      gSequenceActive()
    ) {
      lastgClick.current = null;
      navigate("Drafts");
      return;
    }

    if (
      controller[KeyCodes.U]?.pressed &&
      e.keyCode === KeyCodes.U &&
      gSequenceActive()
    ) {
      lastgClick.current = null;
      navigate("Scheduled");
      return;
    }

    if (e.keyCode === KeyCodes.G) {
      lastgClick.current = new Date().getTime();
      setTimeout(() => {
        lastgClick.current = null;
      }, inboxConfig.interactions.keyboard.gKeyDelayMs);
      return;
    }

    if (e.keyCode === KeyCodes.ENTER) {
      e.preventDefault();
      if (selectedKeyboardRow?.item.kind === "draft") {
        openDraft(selectedKeyboardRow.item.draft);
      } else {
        openTask("view");
      }
      return;
    }

    if (e.keyCode === KeyCodes.R && cmdControl) {
      e.preventDefault();
      if (selectedKeyboardRow?.item.kind === "draft") {
        openDraft(selectedKeyboardRow.item.draft);
        return;
      }
      openTask("reply");
    }
    else if (
      e.keyCode === KeyCodes.V &&
      e.altKey &&
      !e.shiftKey &&
      selectedKeyboardRow?.item.kind === "notification"
    )
      openTask("audio");
    else if (e.keyCode === KeyCodes.J || e.keyCode === KeyCodes.ARROW_DOWN) {
      e.preventDefault();
      if (keyboardNavigationStarted.current) {
        const targetRow = getAdjacentInboxKeyboardRow(
          keyboardRows,
          selectedKeyboardRow?.key ?? null,
          1,
        );
        if (targetRow) focusKeyboardRow(targetRow, 1);
        return;
      }
      const firstRow = keyboardRows[0];
      if (firstRow) focusKeyboardRow(firstRow, "boundary");
      return;
    }
    else if (
      (e.keyCode === KeyCodes.K || e.keyCode === KeyCodes.ARROW_UP) &&
      !cmdControl
    ) {
      e.preventDefault();
      if (keyboardNavigationStarted.current) {
        const targetRow = getAdjacentInboxKeyboardRow(
          keyboardRows,
          selectedKeyboardRow?.key ?? null,
          -1,
        );
        if (targetRow) focusKeyboardRow(targetRow, -1);
        return;
      }
      const firstRow = keyboardRows[0];
      if (firstRow) focusKeyboardRow(firstRow, "boundary");
      return;
    }

    if (selectedKeyboardRow?.item.kind !== "notification") return;

    if (e.keyCode === KeyCodes.O && e.shiftKey && cmdControl) {
      e.preventDefault();
      toggleSubtaskLinking();
    }

    const selectedNotification = selectedKeyboardRow.item.notification;
    if (e.keyCode === KeyCodes.U && selectedNotification.id) {
      updateNotification(selectedNotification.id);
      markUnseen(selectedNotification);
    } else if (
      e.keyCode === KeyCodes.E ||
      (e.keyCode === KeyCodes.E && cmdControl)
    ) {
      e.preventDefault();
      void eHandler(cmdControl, undefined, "keyboard");
    }

    if (e.keyCode === KeyCodes.S && e.altKey && selectedNotification.task) {
      e.preventDefault();
      return starTaskUpdateInCache(selectedNotification);
    }
  };

  const eHandler = async (
    cmdControl: boolean,
    specificIndex: number | undefined,
    source: "keyboard" | "mouse" | "swipe",
  ) => {
    if (selectedIdsArray.length > 0 || lastgClick.current !== null) return;
    let targetNotification: INotification | undefined;
    if (specificIndex !== undefined) {
      targetNotification = _notifications[specificIndex];
    } else if (selectedKeyboardRow?.item.kind === "notification") {
      targetNotification = selectedKeyboardRow.item.notification;
    }
    if (!targetNotification) return;
    try {
      await markAsDone(
        targetNotification,
        index,
        cmdControl && targetNotification.task ? "Task" : "Notification",
      );
    } catch (error) {
      console.error("Inbox archive failed", error);
      notifyError(error, { action: "archive-inbox-notification", fallback: "Could not archive this notification" });
    }
  };

  const handleMouseEnter = (
    index: number,
    pointerMovement?: { movementX: number; movementY: number },
  ) => {
    if (
      (!pointerMovement ||
        (pointerMovement.movementX === 0 && pointerMovement.movementY === 0))
    ) return;
    currentHoveredDiv.current = index;
    const hoveredRow = keyboardRows.find(
      (row) =>
        row.item.kind === "notification" &&
        row.item.notificationIndex === index,
    );
    if (hoveredRow) {
      keyboardNavigationStarted.current = true;
      setActiveKeyboardRowKey(hoveredRow.key);
    }
    clearPrefetchHoverTimeout();
    prefetchHoverTimeout.current = setTimeout(() => {
      prefetchInboxTaskDetail(index);
      prefetchHoverTimeout.current = null;
    }, 80);

    if (debounceTimeout.current) {
      setGlobalFocus((prev) => ({ ...prev, currIdx: index }));
      clearTimeout(debounceTimeout.current);
      debounceTimeout.current = null;
    }
  };

  const openTask = async (
    mode: string,
    notification: INotification | null = null,
    index?: number,
  ) => {
    const selectedInbox =
      selectedKeyboardRow?.item.kind === "notification"
        ? selectedKeyboardRow.item.notification
        : undefined;
    const clickTarget = notification ?? selectedInbox;
    if (!clickTarget || clickTarget.type === "AgentBoardAccessRequest") return;

    if (
      clickTarget.type === "Invited" &&
      clickTarget.notification_invite?.inviteURL
    ) {
      return router.push(clickTarget.notification_invite.inviteURL);
    }

    if (clickTarget.type === "AgentMessage" && clickTarget.fromAgentId) {
      if (!disableNotificationSideEffects) {
        markSeenOnOpen(clickTarget);
      }
      const res = await fetch("/api/ai-chat/create-session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agentId: clickTarget.fromAgentId }),
      });
      const data = (await res.json().catch((error: unknown) => { console.warn("[inboxSplit] Could not read the agent chat session response", error instanceof Error ? error.message : String(error)); return null; })) as {
        session?: { id: string };
      } | null;
      if (data?.session?.id) {
        router.push(`/chat/${data.session.id}`);
      }
      return;
    }

    if (!disableNotificationSideEffects) {
      markSeenOnOpen(clickTarget);
    }

    const tasksPlayList = buildUniqueTasksPlaylist(_notifications);
    setTasksPlayList(tasksPlayList);

    const queryParams = buildQueryParams(mode);
    const inboxFlowQuery = disableInboxFlow
      ? ""
      : queryParams
        ? `?${inboxConfig.urls.queryParams.inboxFlow}&${queryParams.slice(1)}`
        : `?${inboxConfig.urls.queryParams.inboxFlow}`;

    const mentionedQueryParam =
      clickTarget.type === "Mentioned" && clickTarget.commentId
        ? commentIdHash(clickTarget.commentId)
        : "";
    return navigateToTask(
      notification
        ? notification.projectId
        : clickTarget.project?.id ?? clickTarget.projectId,
      clickTarget.task?.uniqueIndex,
      "push",
      withDecisionCommentAnchor(
        `${inboxFlowQuery}${mentionedQueryParam}`,
        clickTarget.decisionCommentId,
        decisionCommentLinks,
      ),
      ticketFromInbox(clickTarget),
    );
  };

  const buildUniqueTasksPlaylist = (notifications: INotification[]) =>
    buildInboxTasksPlaylist(
      notifications,
      decisionCommentLinks,
      (!rankedSplit) ? { oldestFirst: selectedSplit === "Blocked by you", snapshot } : undefined,
    );

  const buildQueryParams = (mode: string): string =>
    mode === "reply" ? `&${inboxConfig.urls.queryParams.reply}`
      : mode === "audio" ? `&${inboxConfig.urls.queryParams.audio}` : "";

  useInboxSplitKeyboardListeners({
    updateInView, handleKeyDown, handleKeyUp, prefetch: prefetchInboxTaskDetail,
    clearPrefetchHoverTimeout, value, index, focusIndex: globalFocus.currIdx,
    deps: [_notifications, decisionCommentLinks, activeDrafts, keyboardRows,
      selectedKeyboardRow?.key, value, index, _notifications[globalFocus.currIdx],
      showCommands.show, globalFocus.currIdx, lastgClick, selectedCount],
  });

  if (selectedSplit === NEEDS_YOU_SPLIT) return null;
  return (
    <>
      <div
        ref={activeSplitRef}
        data-testid="inbox-list"
        hidden={inboxConfig.visibility.hidden(value, index)}
        style={{
          flex: 1,
          display: inboxConfig.visibility.display(value, index),
          width: "100%",
          flexDirection: "column",
          overflowY: "auto",
        }}
        className={cn(
          "flex flex-col-reverse relative md:mt-4",
          !inboxConfig.visibility.showBulkActions(selectedCount) && "",
        )}
      >
        {value == index &&
        _notifications.length === 0 &&
        activeDrafts.length === 0 ? (
          selectedIdsArray.length > 0 ? (
            <div className="top-0 z-10 hidden items-center py-2 text-icon-hover-gray backdrop-blur-sm md:flex">
              <div className="w-1 shrink-0" aria-hidden="true" />
              <div className="inbox-row-gutter group relative flex shrink-0 items-center justify-end pr-[1px]">
                {renderSelectAllControl()}
              </div>
              <h3 className="inbox-text-left text-meta font-bold uppercase md:!p-0">
                Selected
              </h3>
            </div>
          ) : null
        ) : (
          value == index &&
          groupedInboxEntries.map(([groupKey, group]) => (
            <div key={groupKey} className="date-group">
              <div className="top-0 z-10 flex items-center py-2 text-icon-hover-gray backdrop-blur-sm">
                <div
                  className="hidden w-1 shrink-0 md:block"
                  aria-hidden="true"
                />
                <div className="inbox-row-gutter group relative hidden shrink-0 items-center justify-end pr-[1px] md:flex">
                  {groupKey === selectAllGroupKey && renderSelectAllControl()}
                </div>
                <h3 className="inbox-text-left text-content font-bold uppercase sm:text-meta md:!p-0">
                  {group.label}
                </h3>
              </div>

              <div className="">
                {group.items.map((item) => {
                  if (item.kind === "draft") {
                    const rowKey = `draft-${item.draft.id}`;
                    return (
                      <div
                        id={`inbox-draft-${item.draft.id}`}
                        key={`${groupKey}-draft-${item.draft.id}`}
                      >
                        <InboxDraftRow
                          draft={item.draft}
                          activeDrafts={activeDrafts}
                          userId={currentUser!.id}
                          selected={selectedKeyboardRow?.key === rowKey}
                          onFocus={() => setActiveKeyboardRowKey(rowKey)}
                          onOpen={openDraft}
                        />
                        <div className="message_divider block md:hidden"> </div>
                      </div>
                    );
                  }

                  const { notification, notificationIndex: globalIndex } = item;
                  const mentionedQueryParam = mentionedCommentHash(notification);
                  const intId = parseInt(notification.id);
                  const selected =
                    selectedKeyboardRow?.key ===
                    `notification-${notification.id}`;
                  const isBulkSelected = selectedIds.includes(intId);
                  const isWaitingOnSynthetic = isSyntheticWaitingRow(notification);
                  const renderRowCheckbox = (visibilityClass?: string) =>
                    !disableRowButtons && !disableBulkActions && (
                      <SelectionCheckbox
                        alwaysVisible={selectedIdsArray.length > 0}
                        className={cn(
                          "bg-transparent border-opacity-30",
                          visibilityClass,
                          rowCheckboxStateClasses(isBulkSelected),
                        )}
                        groupName="selection_row"
                        id={intId}
                        isChecked={isBulkSelected}
                        checkmarkColorClass="text-white"
                        onClick={() => toggleSelection(intId)}
                      />
                    );
                  const notificationRow = (
                    <NotificationRow
                      index={globalIndex}
                      taskRef={taskRef}
                      openTask={openTask}
                      handleMouseLeave={handleMouseLeave}
                      handleMouseEnter={handleMouseEnter}
                      selected={selected}
                      markAsDone={markAsDone}
                      eHandler={eHandler}
                      disableButtons={disableRowButtons || isWaitingOnSynthetic}
                      appShellRail={appShellRail}
                    />
                  );

                  return (
                    <div
                      className={`${isBulkSelected ? "bulk-active" : ""}`}
                      data-tutorial-inbox-index={globalIndex}
                      data-tutorial-inbox-notification-id={notification.id}
                      data-tutorial-inbox-task-id={
                        notification.taskId ?? undefined
                      }
                      key={`${groupKey}-notification-${notification.id}-${globalIndex}`}
                    >
                      <NotificationProvider
                        selectedIds={selectedIds}
                        selectedSplit={selectedSplit}
                        isIbxSlctd={isBulkSelected}
                        notification={notification}
                        displayAvatar={preferencesUpdatedAt === 0 && inboxDocument ? inboxDocument.data.displayAvatar : userPreferences?.displayAvatar}
                      >
                        <MaybeSwipeable
                          enabled={isMbl && !isWaitingOnSynthetic && notification.type !== "AgentBoardAccessRequest"}
                          onArchive={() =>
                            void eHandler(false, globalIndex, "swipe")
                          }
                          onSnooze={() => setSnoozeTarget(notification)}
                        >
                          <div
                            className={cn(
                              "group/selection_row relative flex items-center gap-[8px] sm:p-inbox-horizontal md:gap-[0px] md:border-l-4 md:p-0",
                              rowStateClasses({
                                isBulkSelected,
                                selected,
                                hasRowActions: !disableRowButtons && !disableBulkActions,
                              }),
                            )}
                            onMouseEnter={() => handleMouseEnter(globalIndex)}
                            onMouseMove={(event) => {
                              handleMouseEnter(globalIndex, event);
                            }}
                            onMouseLeave={handleMouseLeave}
                            onTouchStart={() => handleTouchStart(globalIndex)}
                          >
                            {renderRowCheckbox("md:!hidden")}
                            <div className="inbox-row-gutter hidden shrink-0 items-center justify-end gap-2 pr-[1px] md:flex">
                              {renderRowCheckbox()}
                              <Seen notification={notification} />
                            </div>
                            {notification.type === "AgentBoardAccessRequest" ? (
                              <div id={`inbox-${notification.id}`} className="min-w-0 flex-1">{boardAccessDecisionCard}</div>
                            ) : notification.type === "AgentMessage" ? (
                              <div className={rowContentClass}>
                                {notificationRow}
                              </div>
                            ) : (
                              <Link
                                className={rowContentClass}
                                onClickCapture={notification.type !== "Invited" ? (event) => {
                                  if (!event.currentTarget.contains(event.target as Node)) return;
                                  const control = (event.target as Element).closest("button, input, select, textarea, a");
                                  if (control && control !== event.currentTarget) return;
                                  event.stopPropagation();
                                  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                                  event.preventDefault();
                                  void openTask("view", notification, globalIndex);
                                } : undefined}
                                onClick={() =>
                                  notification.type !== "Invited" &&
                                  setTasksPlayList(
                                    buildUniqueTasksPlaylist(_notifications),
                                  )
                                }
                                href={
                                  notification.type !== "Invited"
                                    ? withDecisionCommentAnchor(
                                        inboxConfig.urls.taskDetail(
                                          notification.projectId as ProjectId,
                                          notification.task?.uniqueIndex,
                                          `&split=${encodeURIComponent(selectedSplit)}${mentionedQueryParam}`,
                                        ),
                                        notification.decisionCommentId,
                                        decisionCommentLinks,
                                      )
                                    : (notification.notification_invite
                                        ?.inviteURL ?? "")
                                }
                              >
                                {notificationRow}
                              </Link>
                            )}
                          </div>
                        </MaybeSwipeable>
                      </NotificationProvider>
                      <div className="message_divider block md:hidden"> </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </div>

      {snoozeTarget && (
        <RemindMeComponent
          closeHandler={() => setSnoozeTarget(null)}
          isBulkMode
          bulkItems={[{ taskId: snoozeTarget.taskId, projectId: snoozeTarget.projectId }]}
        />
      )}

      {showSubtaskLinkingModal && (
        <SubtaskLinkingModal
          closeHandler={toggleSubtaskLinking}
          taskInfo={toSubtaskLinkingInfo(_notifications[globalFocus.currIdx].task)}
        />
      )}
    </>
  );
};

export default InboxSplit;
