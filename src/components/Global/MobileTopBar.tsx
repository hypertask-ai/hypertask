
"use client";


import { lazy, Suspense, useState, type ComponentType } from "react";
import { usePathname } from "next/navigation";
import { useShownPath } from "@/hooks/Task Detail/useShownPath";
import { PanelLeft } from "lucide-react";
import { useRecoilValue } from "@/lib/state";
import { mobileTopBarTitleAtom } from "@/store";
import { IUser } from "@/models/model";
import { MOBILE_TARGET, PRESS_FEEDBACK } from "@/lib/configs/general.config";
import { useHydrated } from "@/hooks/General/useHydrated";
import MobileTopBarActions from "./MobileTopBarActions";
import PhoneTicketTopBar from "./PhoneTicketTopBar";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_10923_THUMB_BUTTONS_FLAG } from "@/lib/flags/definitions/htpr-10923-thumb-buttons";
import { HTPR_10911_PHONE_TICKET_PAGE_FLAG } from "@/lib/flags/definitions/htpr-10911-phone-ticket-page";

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
  const phoneTicketPageOn = useFlag(HTPR_10911_PHONE_TICKET_PAGE_FLAG);
  const actionsBelowCommentBox = useFlag(HTPR_10923_THUMB_BUTTONS_FLAG);
  const hydrated = useHydrated();
  const pathname = useShownPath(usePathname());
  const calendarTitle = useRecoilValue(mobileTopBarTitleAtom);
  const [showBoards, setShowBoards] = useState(false);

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

  if (phoneTicketPageOn && pathname?.startsWith("/detail")) {
    return (
      <PhoneTicketTopBar>
        <MobileTopBarActions currentUser={currentUser} onCalendar={false} hideAccount hideCommands={actionsBelowCommentBox} />
      </PhoneTicketTopBar>
    );
  }

  return (
    <>
      <header
        data-testid="mobile-top-bar"
        className={`${onDetail ? "absolute" : "fixed [html:has([data-ticket-page])_&]:absolute"} inset-x-0 top-0 z-floating flex items-stretch gap-[10px] bg-containerBackground px-[14px] md:hidden`}
        style={{
          height: "calc(48px + env(safe-area-inset-top))",
          paddingTop: "env(safe-area-inset-top)",
        }}
      >
        <button
          type="button"
          aria-label="Switch board"
          onClick={() => setShowBoards(true)}
          className={`${MOBILE_TARGET} ${PRESS_FEEDBACK} text-white-black`}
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
