import React, { useContext, useLayoutEffect, useRef, useState } from "react";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_7622_AI_SETTINGS_FLAG } from "@/lib/flags/definitions/htpr-7622-ai-settings";
import { usePathname } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import Tooltip from "@/components/Common/Tooltip";
import { MobileViewContext } from "@/lib/contexts/mobileContext";
import { cn } from "@/utils/undoActions/helperFuncs";

const DETAIL_PAGE_MIN_WIDTH = 944;

interface AIChatClosedLayoutProps {
  children: React.ReactNode;
  mobileTopBarVisible?: boolean;
  mobileTabBarVisible?: boolean;
  mobilePullCommandEnabled?: boolean;
  onOpenAIChat: () => void;
  panels?: React.ReactNode;
  chatOpen?: boolean;
  sidebarWidthPx?: number;
}

export default function AIChatClosedLayout({
  children,
  mobileTopBarVisible = false,
  mobileTabBarVisible = false,
  mobilePullCommandEnabled = false,
  onOpenAIChat,
  panels,
  chatOpen = false,
  sidebarWidthPx = 0,
}: AIChatClosedLayoutProps) {
  const [interactive, setInteractive] = useState(false);
  const openerDisabled = !interactive;
  useLayoutEffect(() => setInteractive(true), []);
  const pathname = usePathname();
  const isMobile = useContext(MobileViewContext);
  const isDetailPage = pathname?.startsWith("/detail") ?? false;
  const isLoginPage = pathname?.startsWith("/login") ?? false;
  const settingsChatEnabled = useFlag(HTPR_7622_AI_SETTINGS_FLAG);
  const [sidebarOverlays, setSidebarOverlays] = useState(false);
  const previousIsMobile = useRef(isMobile);
  const [viewportKey, setViewportKey] = useState(0);

  useLayoutEffect(() => {
    if (previousIsMobile.current !== isMobile && isDetailPage && !chatOpen) {
      setViewportKey((key) => key + 1);
    }
    previousIsMobile.current = isMobile;
  }, [isMobile, isDetailPage, chatOpen]);

  useLayoutEffect(() => {
    if (isMobile || sidebarWidthPx <= 0) return;
    const update = () => setSidebarOverlays(
      window.innerWidth < Math.max(768, sidebarWidthPx + (isDetailPage ? DETAIL_PAGE_MIN_WIDTH : 340))
    );
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [isMobile, sidebarWidthPx, isDetailPage]);

  const workspaceClasses = cn(
    "outline-none",
    mobileTopBarVisible &&
      "mobile-tab-bar-content max-md:pt-[var(--mobile-top-bar-h)]",
    mobileTabBarVisible && "max-md:pb-[var(--mobile-dock-h,calc(65px+env(safe-area-inset-bottom,0px)))] max-md:has-[[data-ticket-page]]:pb-0",
    mobilePullCommandEnabled && "mobile-pull-command-enabled"
  );

  if (
    (pathname?.startsWith("/settings") && !settingsChatEnabled) ||
    pathname?.startsWith("/agents/chat")
  ) {
    return <>{children}</>;
  }

  const phoneDetailWithoutChat = isDetailPage && isMobile && !chatOpen;

  return (
    <div key={viewportKey} data-ai-chat-ready={interactive} className={cn(phoneDetailWithoutChat ? "contents" : "flex", !isDetailPage && "h-screen has-[[data-ticket-page]]:h-auto")}>
      <div
        data-ai-workspace
        tabIndex={-1}
        className={cn(
          workspaceClasses,
          !phoneDetailWithoutChat && "@container min-w-0 flex-1",
          !isDetailPage && "[&:not(:has([data-ticket-page]))]:overflow-x-auto"
        )}
      >
        {children}
      </div>
      {!phoneDetailWithoutChat && !isLoginPage && <div
        data-ai-chat-slot
        className={sidebarWidthPx > 0 && !isMobile
          ? sidebarOverlays
            ? "fixed right-0 top-0 z-sticky bg-ai-chat"
            : "shrink-0 bg-ai-chat max-md:fixed max-md:right-0 max-md:top-0 max-md:z-sticky"
          : "contents"}
        style={sidebarWidthPx > 0 && !isMobile ? { width: sidebarWidthPx } : undefined}
      >
        {panels}
      </div>}
      {panels === undefined && !isMobile && !isLoginPage && !pathname?.startsWith("/agents/chat") && (
        <button
          tabIndex={-1}
          onClick={onOpenAIChat}
          disabled={openerDisabled}
          aria-busy={openerDisabled || undefined}
          aria-label="Open AI chat"
          className="group fixed right-1 top-2 z-sticky flex h-[20px] items-center justify-center text-text-light-gray hover:text-white-black disabled:cursor-wait"
        >
          <ChevronLeft size={16} strokeWidth={1.75} />
          <Tooltip left={-120} bottom={-8} text="AI chat" keyCombination={["5"]} />
        </button>
      )}
    </div>
  );
}
