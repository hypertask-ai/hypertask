import type { QueryClient } from "@tanstack/react-query";
import type { RefObject } from "react";
import { inboxDataQueryKey } from "@/hooks/Inbox/useGetNotifications";
import type { IUserDraft } from "@/hooks/General/useGetUserDrafts";
import { KeyCodes } from "@/lib/constants/keyboard-handler";
import { inboxConfig } from "@/lib/configs/inbox.config";
import { getAdjacentInboxKeyboardRow } from "@/lib/inboxKeyboardNavigation";
import type { INotification } from "@/models/model";
import { markAsUnseen } from "@/utils/api/Inbox";
import { returnIfModalOrInputActive } from "@/utils/helperFunctions/helperFunctions";
import type { InboxKeyboardTimelineRow } from "./inboxSplitHelpers";
const classNamesToReturnFrom = ["modal-open", "ProseMirror ProseMirror-focused", undefined];

type InboxSplitKeyDownOptions = {
  value: number; index: number; isApple: boolean; controller: Record<number, { pressed: boolean }>;
  selectedKeyboardNotificationIndex: number | null;
  bulkHandleKeyDown: (event: KeyboardEvent, currentFocusIndex?: number) => { newFocusIndex?: number | null } | undefined;
  showCommands: { show: boolean }; keyboardRows: InboxKeyboardTimelineRow[];
  selectedKeyboardRow: InboxKeyboardTimelineRow | null;
  focusKeyboardRow: (row: InboxKeyboardTimelineRow, direction?: -1 | 1 | "boundary") => void;
  keyboardNavigationStarted: RefObject<boolean>; lastgClick: RefObject<number | null>;
  navigate: (page: "Drafts" | "Scheduled") => void; router: { push: (href: string) => void };
  currentProject: { id?: number } | null;
  goToProjectShortcut: (projectId: number, updateBoardCookie?: boolean) => void;
  openTask: (mode: string) => void; openDraft: (draft: IUserDraft) => void;
  updateNotification: (notificationIndex: string) => void;
  queryClient: QueryClient; queryKey?: readonly unknown[]; currentUser?: { id?: number } | null;
  starTaskUpdateInCache: (notification: INotification) => Promise<void>;
  toggleSubtaskLinking: () => void;
  eHandler: (cmd: boolean, index: number | undefined, source: "keyboard" | "mouse" | "swipe") => Promise<void>;
};

export const useInboxSplitKeyDown = ({
  value, index, isApple, controller, selectedKeyboardNotificationIndex, bulkHandleKeyDown,
  showCommands, keyboardRows, selectedKeyboardRow, focusKeyboardRow, keyboardNavigationStarted,
  lastgClick, navigate, router, currentProject, goToProjectShortcut, openTask, openDraft,
  updateNotification, queryClient, queryKey, currentUser, starTaskUpdateInCache,
  toggleSubtaskLinking, eHandler,
}: InboxSplitKeyDownOptions) => {
  const handleKeyDown = async (e: KeyboardEvent) => {
    if (value !== index) return;
    if (e.target instanceof Element && (
      e.target.closest('[data-inbox-draft-control="true"]') ||
      e.target.closest('[data-inbox-decision-control="true"]'))) return;
    const cmdControl = (isApple && e.metaKey) || (!isApple && e.ctrlKey);
    if (controller[e.keyCode]) controller[e.keyCode].pressed = true;
    const bulkResult = selectedKeyboardNotificationIndex === null
      ? undefined : bulkHandleKeyDown(e, selectedKeyboardNotificationIndex);
    if (e.defaultPrevented && bulkResult?.newFocusIndex !== undefined && bulkResult.newFocusIndex !== null) {
      const targetRow = keyboardRows.find(
        (row) => row.item.kind === "notification" && row.item.notificationIndex === bulkResult.newFocusIndex,
      );
      if (targetRow) focusKeyboardRow(targetRow);
      return;
    }
    const keyTarget = e.target instanceof Element ? e.target : null;
    if (
      keyTarget?.closest("input, textarea, select, [contenteditable]") ||
      returnIfModalOrInputActive() || showCommands.show ||
      document?.activeElement?.role === "dialog" ||
      document?.activeElement?.id === "modalButtons" ||
      document.activeElement?.tagName === "INPUT" ||
      document.activeElement?.id === "htc" ||
      classNamesToReturnFrom.includes(document?.activeElement?.className) ||
      document.activeElement?.id === "boardManager"
    ) return;
    const gSequenceActive = () =>
      lastgClick.current && Date.now() - lastgClick.current < inboxConfig.interactions.keyboard.gKeyDelayMs;
    if (controller[KeyCodes.G]?.pressed && e.keyCode === KeyCodes.G && gSequenceActive()) {
      lastgClick.current = null;
      e.preventDefault();
      const boundary = keyboardRows[e.shiftKey ? keyboardRows.length - 1 : 0];
      if (boundary) focusKeyboardRow(boundary, "boundary");
      return;
    }
    if (controller[KeyCodes.T]?.pressed && e.keyCode === KeyCodes.T && gSequenceActive()) {
      lastgClick.current = null;
      const projectId = selectedKeyboardRow?.item.kind === "draft"
        ? selectedKeyboardRow.item.draft.task.projectId
        : selectedKeyboardRow?.item.notification.projectId;
      if (!projectId || projectId === currentProject?.id) router.push("/");
      else goToProjectShortcut(projectId, true);
      return;
    }
    if (controller[KeyCodes.D]?.pressed && e.keyCode === KeyCodes.D && gSequenceActive()) {
      lastgClick.current = null;
      navigate("Drafts");
      return;
    }
    if (controller[KeyCodes.U]?.pressed && e.keyCode === KeyCodes.U && gSequenceActive()) {
      lastgClick.current = null;
      navigate("Scheduled");
      return;
    }
    if (e.keyCode === KeyCodes.G) {
      lastgClick.current = Date.now();
      setTimeout(() => { lastgClick.current = null; }, inboxConfig.interactions.keyboard.gKeyDelayMs);
      return;
    }
    if (e.keyCode === KeyCodes.ENTER) {
      e.preventDefault();
      return selectedKeyboardRow?.item.kind === "draft"
        ? openDraft(selectedKeyboardRow.item.draft) : openTask("view");
    }
    if (e.keyCode === KeyCodes.R && cmdControl) {
      e.preventDefault();
      if (selectedKeyboardRow?.item.kind === "draft") {
        openDraft(selectedKeyboardRow.item.draft);
        return;
      }
      openTask("reply");
    } else if (
      e.keyCode === KeyCodes.V && e.altKey && !e.shiftKey &&
      selectedKeyboardRow?.item.kind === "notification"
    ) {
      openTask("audio");
    } else if (e.keyCode === KeyCodes.J || e.keyCode === KeyCodes.ARROW_DOWN) {
      e.preventDefault();
      const next = keyboardNavigationStarted.current
        ? getAdjacentInboxKeyboardRow(keyboardRows, selectedKeyboardRow?.key ?? null, 1)
        : keyboardRows[0];
      if (next) focusKeyboardRow(next, keyboardNavigationStarted.current ? 1 : "boundary");
      return;
    } else if ((e.keyCode === KeyCodes.K || e.keyCode === KeyCodes.ARROW_UP) && !cmdControl) {
      e.preventDefault();
      const next = keyboardNavigationStarted.current
        ? getAdjacentInboxKeyboardRow(keyboardRows, selectedKeyboardRow?.key ?? null, -1)
        : keyboardRows[0];
      if (next) focusKeyboardRow(next, keyboardNavigationStarted.current ? -1 : "boundary");
      return;
    }
    if (selectedKeyboardRow?.item.kind !== "notification") return;
    if (e.keyCode === KeyCodes.O && e.shiftKey && cmdControl) { e.preventDefault(); toggleSubtaskLinking(); }
    const selectedNotification = selectedKeyboardRow.item.notification;
    if (e.keyCode === KeyCodes.U && selectedNotification.id) {
      updateNotification(selectedNotification.id);
      void markAsUnseen(
        Number.parseInt(selectedNotification.id), selectedNotification.seen, undefined,
      ).finally(() => queryClient.invalidateQueries({
        queryKey: queryKey ?? inboxDataQueryKey(currentUser?.id), exact: true,
      }));
    } else if (e.keyCode === KeyCodes.E || (e.keyCode === KeyCodes.E && cmdControl)) {
      e.preventDefault();
      void eHandler(cmdControl, undefined, "keyboard");
    }
    if (e.keyCode === KeyCodes.S && e.altKey && selectedNotification.task) {
      e.preventDefault();
      return starTaskUpdateInCache(selectedNotification);
    }
  };
  return handleKeyDown;
};
