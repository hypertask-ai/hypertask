import { useKeepAiChatClosed } from "@/hooks/General/useKeepAiChatClosed";
import { useRecoilValue } from "@/lib/state";
import {
  aiChatPinnedAtom,
  openAiChatByDefaultAtom,
  isAiChatSidebarModeAtom,
  aiChatSidebarWidthPxAtom,
} from "@/store";
import { AI_CHAT_SIDEBAR_MIN_PX } from "@/lib/configs/style.config";
import {
  shouldShowMobileTabBar,
  shouldShowMobileDock,
  shouldShowMobilePrimaryDock,
  isTicketPagePath,
} from "@/components/Global/mobileShellVisibility";

export function usePageLoadReservations({
  mbl,
  pathname,
  authenticatedUserId,
  currentUserId,
  showAiChatInterface,
  reserveBoardChat,
  aiChatSwitchReserve,
  aiChatAutoOpenSuppressed,
  commentComposerOpen,
  agentChatHidesMobileShell,
}: {
  mbl: boolean;
  pathname: string | null;
  authenticatedUserId: number | null;
  currentUserId: number | undefined;
  showAiChatInterface: boolean;
  reserveBoardChat: boolean;
  aiChatSwitchReserve?: boolean;
  aiChatAutoOpenSuppressed: boolean;
  commentComposerOpen: boolean;
  agentChatHidesMobileShell: boolean;
}) {
  const { keepAiChatClosed, ready: chatAutoOpenReady } = useKeepAiChatClosed();
  let legacyChatReservationReady = false;
  const isTaskDetailPage = pathname?.startsWith("/detail") ?? false;
  const aiChatPinned = useRecoilValue(aiChatPinnedAtom);
  const openAiChatByDefault = useRecoilValue(openAiChatByDefaultAtom);
  const isAiChatSidebarMode = useRecoilValue(isAiChatSidebarModeAtom);
  const aiChatSidebarWidthPx = useRecoilValue(aiChatSidebarWidthPxAtom);
  const reserveAiSidebar = !mbl && isAiChatSidebarMode && (
    showAiChatInterface || (aiChatSwitchReserve ?? (legacyChatReservationReady && !keepAiChatClosed && (reserveBoardChat || (
      isTaskDetailPage && authenticatedUserId !== null &&
      (aiChatPinned || (openAiChatByDefault && !aiChatAutoOpenSuppressed))
    ))))
  );
  const sidebarWidthPx = reserveAiSidebar
    ? Math.max(aiChatSidebarWidthPx, AI_CHAT_SIDEBAR_MIN_PX)
    : 0;

  const signedIn = authenticatedUserId !== null || Boolean(currentUserId);
  const mobileShellRoute = signedIn && shouldShowMobileTabBar(pathname);
  const showMobileShellPath = mbl && mobileShellRoute;
  const showMobileTabBar = mobileShellRoute && !agentChatHidesMobileShell;
  const showMobileBottomInset =
    signedIn &&
    shouldShowMobileDock(pathname) &&
    !isTicketPagePath(pathname) &&
    !commentComposerOpen &&
    !agentChatHidesMobileShell;

  const showMobileBottomNav =
    showMobileBottomInset && shouldShowMobilePrimaryDock(pathname);

  return { sidebarWidthPx, showMobileShellPath, showMobileTabBar, showMobileBottomInset, showMobileBottomNav };
}
