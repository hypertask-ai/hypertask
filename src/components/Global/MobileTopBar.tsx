
"use client";


import { lazy, Suspense, useEffect, useRef, useState, type ComponentType } from "react";
import { usePathname } from "next/navigation";
import { PanelLeft } from "lucide-react";
import { useRecoilValue } from "@/lib/state";
import { mobileTopBarTitleAtom } from "@/store";
import { IUser } from "@/models/model";
import { MOBILE_TARGET } from "@/lib/configs/general.config";
import { useHydrated } from "@/hooks/General/useHydrated";
import MobileTopBarActions from "./MobileTopBarActions";

const MobileTitleSheet = lazy(() => import("./MobileTitleSheet"));
const MobileHeaderStrip = lazy(() => import("./MobileHeaderStrip"));

export async function loadFirstScreenControls() {
  const header = await import("./MobileHeaderStrip");
  return { HeaderStrip: header.default };
}

const MobileTopBar = ({
  currentUser,
  boardUsable,
  headerStrip,
}: {
  currentUser: IUser | null;
  boardUsable: boolean;
  headerStrip?: ComponentType<{ calendarTitle?: string | null }>;
}) => {
  const HeaderStrip = headerStrip ?? MobileHeaderStrip;
  const hydrated = useHydrated();
  const pathname = usePathname();
  const calendarTitle = useRecoilValue(mobileTopBarTitleAtom);
  const [showBoards, setShowBoards] = useState(false);
  const headerRef = useRef<HTMLElement>(null);

  const onCalendar = pathname?.startsWith("/calendar") ?? false;
  const onAgentChat = pathname?.startsWith("/agents/chat") ?? false;
  const onDetail = pathname?.startsWith("/detail") ?? false;
  const onProject = pathname?.startsWith("/project") ?? false;
  const deferredControlsReady = !onProject || boardUsable;
  const headerStripReady = deferredControlsReady && (Boolean(headerStrip) || hydrated);
  let fallbackTitle = onProject ? "Board" : "";
  if (pathname === "/pages") {
    fallbackTitle = "Pages";
  } else if (onCalendar) {
    fallbackTitle = calendarTitle ?? "Calendar";
  } else if (onAgentChat) {
    fallbackTitle = calendarTitle ?? "Agents";
  } else if (pathname?.startsWith("/inbox")) {
    fallbackTitle = "Inbox";
  } else if (pathname?.startsWith("/search")) {
    fallbackTitle = "Search";
  }

  useEffect(() => {
    const header = headerRef.current;
    if (!header) return;
    if (!onDetail) {
      header.style.transform = "";
      return;
    }
    let frame: number | undefined;
    const apply = () => {
      frame = undefined;
      const scrolled =
        window.scrollY || document.documentElement.scrollTop || 0;
      const shift = Math.max(0, Math.min(scrolled, header.offsetHeight));
      header.style.transform = shift > 0 ? `translateY(-${shift}px)` : "";
    };
    const onScroll = () => {
      if (frame === undefined) frame = window.requestAnimationFrame(apply);
    };
    apply();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      header.style.transform = "";
    };
  }, [onDetail, pathname]);

  return (
    <>
      <header
        ref={headerRef}
        data-testid="mobile-top-bar"
        className="fixed inset-x-0 top-0 z-floating flex items-stretch gap-[10px] bg-containerBackground px-[14px] will-change-transform md:hidden"
        style={{
          height: "calc(48px + env(safe-area-inset-top))",
          paddingTop: "env(safe-area-inset-top)",
        }}
      >
        <button
          type="button"
          aria-label="Switch board"
          onClick={() => setShowBoards(true)}
          className={`${MOBILE_TARGET} text-white-black`}
        >
          <PanelLeft size={18} strokeWidth={1.75} />
        </button>

        <div className="relative flex min-w-0 flex-1 items-stretch overflow-hidden">
          {headerStripReady ? headerStrip ? (
            <HeaderStrip calendarTitle={calendarTitle} />
          ) : (
            <Suspense
              fallback={(
                <span className="flex min-w-0 items-center truncate text-dense font-semibold text-white-black">
                  {fallbackTitle}
                </span>
              )}
            >
              <HeaderStrip calendarTitle={calendarTitle} />
            </Suspense>
          ) : (
            <span className="flex min-w-0 items-center truncate text-dense font-semibold text-white-black">
              {fallbackTitle}
            </span>
          )}
        </div>

        {deferredControlsReady && (
          <MobileTopBarActions currentUser={currentUser} onCalendar={onCalendar} />
        )}
      </header>

      {showBoards && (
        <Suspense fallback={null}>
          <MobileTitleSheet onClose={() => setShowBoards(false)} />
        </Suspense>
      )}
    </>
  );
};

export default MobileTopBar;
