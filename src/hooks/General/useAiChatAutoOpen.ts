"use client";

import { useEffect, useRef } from "react";
import { HTPR_7983_FREE_MODE_SIGNUP_FLAG } from "@/lib/flags/definitions/htpr-7983-free-mode-signup";
import { HTPR_10417_SIDEBAR_ONBOARDING_FLAG } from "@/lib/flags/definitions/htpr-10417-sidebar-onboarding";
import { usePathname, useSearchParams } from "next/navigation";
import { useRecoilState, useRecoilValue, useSetRecoilState } from "@/lib/state";
import { aiChatAutoOpenPageAtom, aiChatAutoOpenSuppressedAtom, aiChatPinnedAtom, aiChatExplicitOpenAtAtom, aiChatEmbeddedTicketPathAtom, aiChatNewTicketPathAtom, currentUserAtom, currentProjectAtom, showAIChatInterfaceAtom } from "@/store";
import { useFlag } from "@/hooks/useFlag";
import { chatBoardIdFromUrl, chatNavigationKey, readChatNavigationState, writeChatNavigationState } from "@/lib/aiChat/chatNavigationState";
import type { ProjectId } from "@/lib/ids";
import { readChatOpenForSession } from "@/lib/aiChat/chatOpenSession";
import { aiChatAutoOpenPage } from "@/lib/aiChat/autoOpenPreferences";
import { guestAutoOpenAllowed, hasSidebarOnboardingWelcome, markSidebarOnboardingWelcome, sidebarOnboardingAutoOpenAllowed, signedInBoardAutoOpenAllowed } from "@/lib/aiChat/guestAutoOpen";
import { useConnectAgentOverlay } from "@/hooks/useConnectAgentOverlay";
import type { ProjectId } from "@/lib/ids";
import { useAiChatOpenPreferences, useSyncAiChatOpenPreferences } from "./useAiChatOpenPreferences";
import { useHydrated } from "./useHydrated";
import { useKeepChatClosed } from "./useKeepChatClosed";

function pageChangedSinceLastVisit(previous: string | null, lastSaved: string | null, pageKey: string, stableDefaultView: boolean) {
  const neverRecorded = previous === null && lastSaved === null;
  if (stableDefaultView && /^\d+:\/(project|demo):/.test(pageKey)) {
    return !neverRecorded && (previous ?? lastSaved)?.replace(/:default$/, ":") !== pageKey.replace(/:default$/, ":");
  }
  return !neverRecorded && (previous ?? lastSaved) !== pageKey;
}

export function useAiChatAutoOpen(mobile: boolean, authenticatedUserId: number | null = null) {
  const hydrated = useHydrated();
  const guestAutoOpenEnabled = useFlag(HTPR_7983_FREE_MODE_SIGNUP_FLAG);
  const sidebarOnboardingEnabled = useFlag(HTPR_10417_SIDEBAR_ONBOARDING_FLAG);
  useSyncAiChatOpenPreferences();
  const { enabled, ready, flagReady, values } = useAiChatOpenPreferences();
  const { keepChatClosed, ready: keepChatClosedReady } = useKeepChatClosed();
  const savedSwitchesReadyForOpen = keepChatClosedReady;
  const chatAutoOpenAllowed = savedSwitchesReadyForOpen && !keepChatClosed;
  const user = useRecoilValue(currentUserAtom);
  const board = useRecoilValue(currentProjectAtom);
  const route = usePathname();
  const embeddedTicketPath = useRecoilValue(aiChatEmbeddedTicketPathAtom);
  const pathname = embeddedTicketPath ?? route;
  const search = useSearchParams();
  const boardId = board?.id ?? chatBoardIdFromUrl(pathname, search?.get("id"));
  const navigationKey = chatNavigationKey(user?.id, boardId as ProjectId | undefined);
  const isWelcomeQuery = search?.get("welcome_ai") === "1";
  const welcomeBoardId = Number(search?.get("id") || board?.id || 0) as ProjectId;
  const handledWelcomeBoards = useRef<Record<number, boolean>>({});
  if (typeof window !== "undefined" && isWelcomeQuery)
    markSidebarOnboardingWelcome(welcomeBoardId);
  const [newTicketPath, setNewTicketPath] = useRecoilState(aiChatNewTicketPathAtom);
  const [suppressed, setSuppressed] = useRecoilState(aiChatAutoOpenSuppressedAtom);
  const pinned = useRecoilValue(aiChatPinnedAtom) === true;
  const [open, setOpen] = useRecoilState(showAIChatInterfaceAtom);
  const setExplicitOpenAt = useSetRecoilState(aiChatExplicitOpenAtAtom);
  const page = pathname ? aiChatAutoOpenPage(pathname, newTicketPath) : null;
  const pageKey = `${user?.id}:${pathname}:${search?.get("id") ?? ""}:${search?.get("view") ?? ""}`;
  const [lastPage, setLastPage] = useRecoilState(aiChatAutoOpenPageAtom);
  const previousPage = useRef<string | null>(null);
  const previousRoute = useRef<string | null>(null);
  const restoredPage = useRef<string | null>(null);
  const restoreVisit = useRef<string | null>(null);
  const attemptedRestore = useRef<string | null>(null);
  const pendingOpenRestore = useRef<boolean | null>(null);
  const visitedNewTicket = useRef(false);
  const autoOpenedPage = useRef<string | null>(null);
  const navigationPageKey = `${navigationKey}:${pageKey}`;
  const fullScreenReturnPage = useRef<string | null>(null);
  const manualOpen = !embeddedTicketPath && (search?.get("newTaskAi") === "1" || isWelcomeQuery || search?.has("agentSidebar") === true);
  const guestAutoOpen = chatAutoOpenAllowed && guestAutoOpenEnabled && guestAutoOpenAllowed({ user, page, mobile });
  const sidebarOnboardingEligible = sidebarOnboardingEnabled && sidebarOnboardingAutoOpenAllowed({ user, page, mobile });
  const sidebarOnboarding = useConnectAgentOverlay(board?.id ?? 0, user?.id ?? 0, sidebarOnboardingEligible);
  const allowed = chatAutoOpenAllowed && (guestAutoOpen || sidebarOnboarding.open || signedInBoardAutoOpenAllowed({
    manualChat: true, page, mobile, savedPreference: page ? values[page] : false, pinned,
  }));

  useEffect(() => {
    if (!enabled || !ready || !savedSwitchesReadyForOpen || !pathname || !user?.id) {
      previousPage.current = null;
      return;
    }
    if (previousPage.current !== pageKey) restoredPage.current = null;
    if (previousRoute.current === null || previousRoute.current.startsWith("/settings")) {
      restoreVisit.current = pageKey;
      attemptedRestore.current = null;
    } else if (previousPage.current !== pageKey) restoreVisit.current = null;
    if (isWelcomeQuery && welcomeBoardId > 0) handledWelcomeBoards.current[welcomeBoardId] = false;
    const welcomeOpen = !embeddedTicketPath && welcomeBoardId > 0 && hasSidebarOnboardingWelcome(welcomeBoardId) && !handledWelcomeBoards.current[welcomeBoardId];
    const savedOpen = readChatNavigationState(navigationKey).open;
    const restorePanel = chatAutoOpenAllowed && navigationKey && page && page !== "aiChatOpenNewTickets" && !manualOpen && !welcomeOpen && typeof savedOpen === "boolean" &&
      restoreVisit.current === pageKey && attemptedRestore.current !== navigationPageKey;
    if (navigationKey && page && restoreVisit.current === pageKey) attemptedRestore.current = navigationPageKey;
    if (!manualOpen && welcomeOpen) handledWelcomeBoards.current[welcomeBoardId] = true;
    previousRoute.current = route;
    const returningFromFullScreen = (previousPage.current ?? lastPage)?.startsWith(`${user.id}:/chat`);
    const changed = pageChangedSinceLastVisit(previousPage.current, lastPage, pageKey, true);
    if (lastPage !== pageKey) setLastPage(pageKey);
    previousPage.current = pageKey;
    if (pathname === newTicketPath) visitedNewTicket.current = true;
    else if (visitedNewTicket.current) {
      visitedNewTicket.current = false;
      setNewTicketPath(null);
    }
    if (fullScreenReturnPage.current !== pageKey) fullScreenReturnPage.current = null;
    if (returningFromFullScreen) {
      autoOpenedPage.current = null;
      fullScreenReturnPage.current = pageKey;
    }

    if (!page || manualOpen || welcomeOpen || fullScreenReturnPage.current === pageKey) return;
    if (restorePanel && typeof savedOpen === "boolean") {
      restoredPage.current = navigationPageKey;
      pendingOpenRestore.current = savedOpen;
      setOpen(savedOpen);
      return;
    }
    if (navigationKey && restoredPage.current === navigationPageKey) return;
    if (changed) setSuppressed(false);
    if ((suppressed && !changed) || !allowed) {
      const savedOffAfterAutoOpen = !allowed && autoOpenedPage.current !== null && !pageChangedSinceLastVisit(autoOpenedPage.current, null, pageKey, true);
      autoOpenedPage.current = null;
      return;
    }
    autoOpenedPage.current = pageKey;
    setExplicitOpenAt(null);
    setOpen(true);
  }, [navigationKey, navigationPageKey, route, enabled, ready, savedSwitchesReadyForOpen, pathname, pageKey, page, newTicketPath, manualOpen, isWelcomeQuery, embeddedTicketPath, welcomeBoardId, allowed, chatAutoOpenAllowed, mobile, user?.id, guestAutoOpen, suppressed, setSuppressed, setOpen, setExplicitOpenAt, setNewTicketPath, lastPage, setLastPage]);

  useEffect(() => {
    if (!enabled || !ready || !savedSwitchesReadyForOpen || !navigationKey || !page || manualOpen) return;
    if (pendingOpenRestore.current !== null) {
      if (open !== pendingOpenRestore.current) return;
      pendingOpenRestore.current = null;
    }
    writeChatNavigationState(navigationKey, { open });
  }, [enabled, ready, savedSwitchesReadyForOpen, navigationKey, page, pageKey, manualOpen, open]);

  const restorationPending = previousRoute.current === null || previousRoute.current.startsWith("/settings") ||
    (restoreVisit.current === pageKey && attemptedRestore.current !== navigationPageKey);
  if (!guestAutoOpen) {
    const canReopen = hydrated && !mobile && !keepChatClosed && page && page !== "aiChatOpenNewTickets" && !manualOpen && restorationPending;
    if (!canReopen) return { reserve: false };
    const leftOpen = readChatNavigationState(chatNavigationKey(user?.id ?? authenticatedUserId ?? undefined, boardId as ProjectId | undefined)).open === true;
    return { reserve: leftOpen || (previousRoute.current === null && readChatOpenForSession()) };
  }
  const active = enabled || !flagReady;
  const pageChanged = pageChangedSinceLastVisit(previousPage.current, lastPage, pageKey, true);
  const savedOpen = readChatNavigationState(navigationKey).open;
  const restoringPanel = chatAutoOpenAllowed && navigationKey && page && page !== "aiChatOpenNewTickets" && typeof savedOpen === "boolean" &&
    (restoredPage.current === navigationPageKey || restorationPending);
  const rememberedOpen = restorationPending ? savedOpen === true : open;
  const reserve = active && !mobile && (restoringPanel ? rememberedOpen : allowed && !(suppressed && !pageChanged));
  return { reserve };
}
