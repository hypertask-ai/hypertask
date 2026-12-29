import { useEffect, useRef } from "react";
import type { QueryClient } from "@tanstack/react-query";
import globalConstants from "@/lib/constants";
import { KeyCodes } from "@/lib/constants/keyboard-handler";
import { markBoardSwitchIntent } from "@/lib/analytics/boardSwitchLatency";
import type { ProjectId, TeamId, UserId } from "@/lib/ids";
import { previousBoardIdFromCookie, type boardFromDeviceFirst } from "@/lib/keyboard/boardShortcutTarget";
import { armGPrefix, consumeGPrefix, createGlobalGShortcutCapture, isGShortcutFocusBlocked, resolveGlobalPageShortcut, type GlobalGShortcutAction } from "@/lib/keyboard/globalGShortcuts";
import { isAppShellShortcutRoute, isGlobalCreateTaskShortcut } from "@/lib/keyboard/globalShortcutRoutes";
import { getLastBoardTeam, setLastBoardTeam } from "@/lib/lastBoardTeam";
import { isAiChatToggleShortcut, preventEscapeOnCommandModes } from "@/lib/providers/globalProviderHelpers";
import { boardContextFromPath, buildSearchUrl } from "@/lib/searchArchive";
import { adjacentTeamForSwitcher, type LastUsedBoards } from "@/lib/teamSwitcherOrder";
import type { useProjectQuery } from "@/hooks/General/useProjectQuery";
import type useHypertasksNavigate from "@/hooks/MultiPages/Route/useHypertasksNavigate";
import type { IProject, ITeam } from "@/models/model";
import type { IShowHypertaskHTC } from "@/store";
import { isEditableElement } from "@/utils/aiChat/focusRequestWindow";
import globalAPIHandlers from "@/utils/api/global";

type KeyController = { [key: number]: { pressed: boolean } };
type ValueRef<T> = { current: T };
type PageKeyActions = Record<"GlobalProvidersEscapeHandler" | "toggleLeftSidebar" | "toggleCreateTaskGlobally" | "openSettings" | "toggleAIChatInterface" | "toggleKeyboardShortcuts", () => void>;

interface GlobalPageKeyContext extends PageKeyActions {
  showCommands: Pick<IShowHypertaskHTC, "mode">;
  controller: KeyController;
  lastgClick: ValueRef<number | null>;
  teamCycleSeq: ValueRef<number>;
  navigate: ReturnType<typeof useHypertasksNavigate>["navigate"];
  router: { push: (href: string) => void };
  queryClient: QueryClient;
  pathname: string | null;
  currentUser: { id: UserId } | null;
  currentProject: IProject | null;
  _currentProject: IProject | null;
  allTeamsForCycle: ITeam[] | undefined;
  lastUsedBoardsForCycle: LastUsedBoards;
  showAiChatInterface: boolean;
  boardShortcutLookup: typeof boardFromDeviceFirst;
  goToProjectShortcut: ReturnType<typeof useProjectQuery>["goToProjectShortcut"];
  setAgentChatTeamCycle: (cycle: { direction: 1 | -1; seq: number }) => void;
}

export async function handleGlobalPageKeys(e: KeyboardEvent, cmdControl: boolean, {
  showCommands, controller, lastgClick, teamCycleSeq, navigate, router, queryClient, pathname, currentUser, currentProject,
  _currentProject, allTeamsForCycle, lastUsedBoardsForCycle, showAiChatInterface, boardShortcutLookup, goToProjectShortcut,
  setAgentChatTeamCycle, GlobalProvidersEscapeHandler, toggleLeftSidebar, toggleCreateTaskGlobally, openSettings,
  toggleAIChatInterface, toggleKeyboardShortcuts,
}: GlobalPageKeyContext) {
  const isInputFocused = ["input", "textarea"].includes((document.activeElement as HTMLElement)?.tagName?.toLowerCase());
  if (document.activeElement?.className === "tiptap ProseMirror ProseMirror-focused" || isInputFocused) return;

  if (e.keyCode === KeyCodes.ESCAPE && !preventEscapeOnCommandModes.includes(showCommands.mode)) GlobalProvidersEscapeHandler();
  if (e.keyCode === KeyCodes.ARROW_DOWN || e.keyCode === KeyCodes.ARROW_UP) e.preventDefault();
  if (controller[e.keyCode]) controller[e.keyCode].pressed = true;
  if (e.keyCode === KeyCodes.G) armGPrefix(lastgClick, globalConstants.gThenKeyDelay);

  const pageShortcut = resolveGlobalPageShortcut(e, cmdControl);
  if (pageShortcut && consumeGPrefix(lastgClick, globalConstants.gThenKeyDelay)) {
    if (e.keyCode === KeyCodes.SEMICOLON) e.preventDefault();
    navigate(pageShortcut, pageShortcut === "Trash" ? _currentProject?.id : undefined);
  }

  if (e.keyCode === KeyCodes.B && !cmdControl && !e.shiftKey && (document.activeElement as HTMLElement)?.tagName?.toLowerCase() !== "select") {
    if (consumeGPrefix(lastgClick, globalConstants.gThenKeyDelay)) {
      e.preventDefault();
      const boardCandidates = [_currentProject?.id, previousBoardIdFromCookie(document.cookie)];
      const fetchBoardList = (): Promise<IProject[]> => globalAPIHandlers.getAllProjectsMinimal("ExtraMinimal");
      const boardId = await boardShortcutLookup(
        queryClient, currentUser?.id, boardCandidates, fetchBoardList,
      );
      if (boardId) {
        markBoardSwitchIntent({ surface: "keyboard_shortcut", projectId: boardId as ProjectId });
        goToProjectShortcut(boardId, true);
      } else {
        router.push("/project");
      }
      return;
    }
  }

  if (e.keyCode === KeyCodes.B && isAppShellShortcutRoute(pathname)) {
    if (cmdControl) {
      e.preventDefault();
      toggleLeftSidebar();
    }
  }

  if (e.altKey && e.shiftKey && !cmdControl && (e.keyCode === KeyCodes.ARROW_DOWN || e.keyCode === KeyCodes.ARROW_UP) && isAppShellShortcutRoute(pathname)) {
    if (!isEditableElement(document.activeElement as HTMLElement | null)) {
      e.preventDefault();
      const direction = e.keyCode === KeyCodes.ARROW_DOWN ? 1 : -1;
      if (pathname?.startsWith("/agents/chat")) {
        teamCycleSeq.current += 1;
        setAgentChatTeamCycle({ direction, seq: teamCycleSeq.current });
      } else {
        const nextTeam = adjacentTeamForSwitcher(allTeamsForCycle ?? [], lastUsedBoardsForCycle, _currentProject?.teamId ?? getLastBoardTeam(), direction);
        const nextBoard = nextTeam?.projects?.[0];
        if (nextTeam && nextBoard) {
          setLastBoardTeam(nextTeam.id as TeamId);
          markBoardSwitchIntent({ surface: "keyboard_shortcut", projectId: nextBoard.id as ProjectId });
          goToProjectShortcut(nextBoard.id, true);
        }
      }
    }
  }

  if (isGlobalCreateTaskShortcut(e, pathname)) {
    if (consumeGPrefix(lastgClick, globalConstants.gThenKeyDelay)) {
      e.preventDefault();
      return navigate("Calendar");
    } else {
      e.preventDefault();
      toggleCreateTaskGlobally();
    }
  }
  if (e.keyCode === KeyCodes.BACKSLASH && !cmdControl && !e.shiftKey) {
    e.preventDefault();
    if (!currentUser) return;
    openSettings();
  }
  if (isAiChatToggleShortcut(e, cmdControl, showAiChatInterface, pathname)) {
    e.preventDefault();
    toggleAIChatInterface();
  }
  if (e.keyCode === KeyCodes.FORWARD_SLASH && e.shiftKey && !cmdControl) {
    e.preventDefault();
    toggleKeyboardShortcuts();
  }
  if (e.keyCode === KeyCodes.FORWARD_SLASH && !cmdControl && !e.shiftKey && !window.location.pathname.includes("/search")) {
    e.preventDefault();
    router.push(buildSearchUrl("", null, false, boardContextFromPath(pathname, currentProject?.id)));
  }
}

export function useGlobalGShortcutCapture(
  navigateFromShortcut: (action: GlobalGShortcutAction) => void | Promise<void>,
  ignoreRef: ValueRef<boolean>,
  lastgClick: ValueRef<number | null>,
) {
  const navigateRef = useRef(navigateFromShortcut);
  navigateRef.current = navigateFromShortcut;
  useEffect(() => {
    const handleGlobalGShortcut = createGlobalGShortcutCapture({
      delayMs: globalConstants.gThenKeyDelay,
      shouldIgnore: () => ignoreRef.current || isGShortcutFocusBlocked(),
      onShortcut: (action) => {
        lastgClick.current = null;
        navigateRef.current(action);
      },
    });
    document.addEventListener("keydown", handleGlobalGShortcut, true);
    return () => document.removeEventListener("keydown", handleGlobalGShortcut, true);
  }, [ignoreRef, lastgClick]);
}

export function useGlobalKeyListeners(handleKeyPress: (event: KeyboardEvent) => Promise<void>, controller: KeyController) {
  const handleKeyUp = (event: KeyboardEvent) => {
    if (controller[event.keyCode]) controller[event.keyCode].pressed = false;
  };
  useEffect(() => {
    document.addEventListener("keydown", handleKeyPress);
    document.addEventListener("keyup", handleKeyUp);
    return () => {
      document.removeEventListener("keydown", handleKeyPress);
      document.removeEventListener("keyup", handleKeyUp);
    };
  }, [handleKeyPress, handleKeyUp]);
}
