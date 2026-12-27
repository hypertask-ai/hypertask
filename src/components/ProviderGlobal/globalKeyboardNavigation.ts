import { useEffect, useRef } from "react";
import type { Pages } from "@/hooks/MultiPages/Route/useHypertasksNavigate";
import globalConstants from "@/lib/constants";
import { KeyCodes } from "@/lib/constants/keyboard-handler";
import {
  createGlobalGShortcutCapture,
  type GlobalGShortcutAction,
} from "@/lib/keyboard/globalGShortcuts";
import {
  orderTeamsForSwitcher,
  type LastUsedBoards,
} from "@/lib/teamSwitcherOrder";
import type { ITeam } from "@/models/model";

type LastGPress = { current: number | null };

const PAGE_BY_G_THEN_KEY = new Map<number, Pages>([
  [KeyCodes.T, "Timers"],
  [KeyCodes.H, "Reminders"],
  [KeyCodes.I, "Inbox"],
  [KeyCodes.SEMICOLON, "Snippets"],
  [KeyCodes.S, "Starred"],
  [KeyCodes.P, "Pinned"],
  [KeyCodes.E, "Task Archive"],
  [KeyCodes.R, "Inbox Archive"],
  [KeyCodes.THREE, "Trash"],
  [KeyCodes.A, "All Tasks"],
  [KeyCodes.M, "My Tasks"],
  [KeyCodes.D, "Drafts"],
  [KeyCodes.U, "Scheduled"],
]);

export function isWithinGThenKeyDelay(lastgClick: LastGPress) {
  return Boolean(
    lastgClick.current &&
      new Date().getTime() - lastgClick.current < globalConstants.gThenKeyDelay,
  );
}

function modifiersAllowGThenKey(e: KeyboardEvent, cmdControl: boolean) {
  const unmodified = !cmdControl && !e.shiftKey && !e.altKey;
  switch (e.keyCode) {
    case KeyCodes.THREE:
      return e.shiftKey;
    case KeyCodes.SEMICOLON:
      return unmodified;
    case KeyCodes.M:
      return (
        unmodified &&
        document.activeElement?.tagName?.toLowerCase() !== "select"
      );
    default:
      return true;
  }
}

export function navigateOnGThenKey(
  e: KeyboardEvent,
  {
    cmdControl,
    lastgClick,
    navigate,
    projectId,
  }: {
    cmdControl: boolean;
    lastgClick: LastGPress;
    navigate: (page: Pages, payload?: number) => void;
    projectId: number | undefined;
  },
) {
  const page = PAGE_BY_G_THEN_KEY.get(e.keyCode);
  if (!page || !modifiersAllowGThenKey(e, cmdControl)) return;
  if (!isWithinGThenKeyDelay(lastgClick)) return;
  if (page === "Snippets") e.preventDefault();
  lastgClick.current = null;
  if (page === "Trash") navigate(page, projectId);
  else navigate(page);
}

export function readPreviousBoardId() {
  return Number(
    decodeURIComponent(
      document.cookie
        .split("; ")
        .find((cookie) => cookie.startsWith("previousBoard="))
        ?.split("=")[1] ?? "",
    )
      .split("|&|")[0]
      ?.replace("project-", ""),
  );
}

export function isTypingInField() {
  const activeElement = document.activeElement as HTMLElement | null;
  const tagName = activeElement?.tagName.toLowerCase();
  return (
    tagName === "input" ||
    tagName === "textarea" ||
    tagName === "select" ||
    activeElement?.isContentEditable === true
  );
}

export function findNextTeamBoard({
  currentTeamId,
  direction,
  lastUsedBoards,
  teams: unorderedTeams,
}: {
  currentTeamId: string | null | undefined;
  direction: 1 | -1;
  lastUsedBoards: LastUsedBoards;
  teams: ITeam[];
}) {
  const teams = orderTeamsForSwitcher(unorderedTeams, lastUsedBoards);
  if (teams.length === 0) return null;
  const currentIndex = teams.findIndex((t) => t.id === currentTeamId);
  const nextIndex =
    currentIndex === -1
      ? 0
      : (currentIndex + direction + teams.length) % teams.length;
  const nextTeam = teams[nextIndex];
  const nextBoard = nextTeam.projects?.[0];
  return nextBoard ? { nextTeam, nextBoard } : null;
}

export function useGlobalGShortcutCapture({
  ignored,
  lastgClick,
  navigate,
}: {
  ignored: boolean;
  lastgClick: LastGPress;
  navigate: (action: GlobalGShortcutAction) => Promise<void>;
}) {
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const ignoredRef = useRef(false);
  ignoredRef.current = ignored;

  useEffect(() => {
    const handleGlobalGShortcut = createGlobalGShortcutCapture({
      delayMs: globalConstants.gThenKeyDelay,
      shouldIgnore: () => {
        if (ignoredRef.current) return true;
        const activeElement = document.activeElement as HTMLElement | null;
        return (
          isTypingInField() ||
          Boolean(activeElement?.closest(".ProseMirror, .chatwindow")) ||
          Boolean(activeElement?.closest("[role='dialog']")) ||
          Boolean(document.querySelector(".modal.show"))
        );
      },
      onShortcut: (action) => {
        lastgClick.current = null;
        navigateRef.current(action);
      },
    });
    document.addEventListener("keydown", handleGlobalGShortcut, true);
    return () =>
      document.removeEventListener("keydown", handleGlobalGShortcut, true);
  }, [lastgClick]);
}
