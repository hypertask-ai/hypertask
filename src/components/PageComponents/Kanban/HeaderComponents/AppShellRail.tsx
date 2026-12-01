"use client";
import { HTPR_8054_GRAPHITE_2_FLAG } from "@/lib/flags/definitions/htpr-8054-graphite-2";
import { HTPR_8035_NEW_TASK_FILL_FLAG } from "@/lib/flags/definitions/htpr-8035-new-task-fill";
import { HTPR_8264_INBOX_ROW_FILL_FLAG } from "@/lib/flags/definitions/htpr-8264-inbox-row-fill";

import Link from "next/link";
import dynamic from "next/dynamic";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import {
  Bot,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  FileText,
  Inbox,
  LogIn,
  Plus,
  Timer,
} from "lucide-react";
import {
  IconoirCalendar,
  IconoirNavArrowLeft,
  IconoirNavArrowRight,
  IconoirMailIn,
  IconoirPage,
  IconoirPlus,
  IconoirCpu,
  IconoirTimer,
  IconoirCreditCard,
  IconoirLogIn,

  IconoirChat,
  IconoirKanban,
  IconoirRocket,
  IconoirRows,
  IconoirSearch,
  IconoirSettings,
  IconoirSidebar,
  IconoirSparks,
  IconoirUserPlus,
} from "@/components/Common/IconoirIcons";
import globalConstants from "@/lib/constants";
import { IProject, IUser } from "@/models/model";
import { useDeviceContext } from "@/lib/contexts/deviceContext";
import { useGlobalUIState } from "@/components/ProviderGlobal/useGlobalUIState";
import Tooltip from "@/components/Common/Tooltip";
import SearchTasksHeader from "./SearchFilterIcon";
import {
  appShellRailExpandedAtom,
  boardLayoutAtom,
  showCommandsAtom,
  showGuestLoginAtom,
} from "@/store";
import { useRecoilState, useRecoilValue, useSetRecoilState } from "@/lib/state";
import { CommandMode } from "@/models/enums";
import useAppShellSurfaceShortcuts, {
  RAIL_TOGGLE_KEY,
} from "@/hooks/Homepage/useAppShellSurfaceShortcuts";
import { useGetAnnouncements } from "@/hooks/MultiPages/Sidebar/useGetAnnouncements";
import { useGetUserPreferences } from "@/hooks/General/useGetUserPreferences";
import { IAnnouncement } from "@/models/Announcements/model";
import { isGuestCookieUser } from "@/lib/demo/isGuestClient";
import { useSettingsNavigation } from "@/components/Modals/Settings/settingsNavigation";
import { useQueryClient } from "@tanstack/react-query";
import { currentPageActionsAtom } from "@/store/currentPageActions";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_7298_STANDALONE_PAGES_FLAG } from "@/lib/flags/definitions/htpr-7298-standalone-pages";
import { HTPR_7309_PAGES_SCREENS_FLAG } from "@/lib/flags/definitions/htpr-7309-pages-screens";
import { HTPR_8035_SIDEBAR_NEW_TASK_FLAG } from "@/lib/flags/definitions/htpr-8035-sidebar-new-task";
import { HTPR_8146_SETTINGS_NAME_FLAG } from "@/lib/flags/definitions/htpr-8146-settings-name";
import { prefetchInboxQuery } from "@/hooks/Inbox/useGetNotifications";
import { HTPR_9686_HIDE_LEFT_SIDEBAR_FLAG } from "@/lib/flags/definitions/htpr-9686-hide-left-sidebar";
import { useLeftSidebarHidden } from "@/hooks/General/useLeftSidebarHidden";
import { appShellRailWidth, LEFT_SIDEBAR_KEY } from "@/lib/leftSidebar";

const FeedbackModal = dynamic(
  () => import("@/components/Modals/Feedback/FeedbackModal")
);

interface AppShellRailProps {
  variant: "board" | "global";
  currentUser: IUser;
  currentProject?: IProject | null;
  notificationsCount?: number;
  notificationsUnseen?: number;
}

const RailItem = ({
  children,
  label,
  wide = false,
}: {
  children: ReactNode;
  label?: string;
  wide?: boolean;
}) => {
  const graphite2Enabled = useFlag(HTPR_8054_GRAPHITE_2_FLAG);
  return (
    <div
      className={
        wide
          ?
            `relative flex h-[34px] w-full items-center ${graphite2Enabled ? "rounded-[4px]" : "rounded-[5px]"} hover:bg-hover-active [&>*]:!justify-start [&>*]:!pl-[10px]`
          : `flex h-[34px] w-[36px] items-center justify-center ${graphite2Enabled ? "rounded-[4px]" : "rounded-[5px]"} hover:bg-hover-active`
      }
    >
      {children}
      {wide && label && (
        <span className="pointer-events-none absolute left-[38px] text-content text-text-light-gray">
          {label}
        </span>
      )}
    </div>
  );
};

const AppShellRail = ({
  variant,
  currentUser,
  currentProject,
  notificationsUnseen = 0,
}: AppShellRailProps) => {
  const isApple = useDeviceContext();
  const graphite2Enabled = useFlag(HTPR_8054_GRAPHITE_2_FLAG);
  let graphite2IconClass = "hidden";
  let defaultIconClass: string | undefined;
  if (graphite2Enabled) {
    graphite2IconClass = "[html:not(.graphite-2)_&]:hidden";
    defaultIconClass = "[.graphite-2_&]:hidden";
  }
  const settingsAccessibleName = useFlag(HTPR_8146_SETTINGS_NAME_FLAG);
  const sidebarNewTask = useFlag(HTPR_8035_SIDEBAR_NEW_TASK_FLAG);
  const newTaskFill = useFlag(HTPR_8035_NEW_TASK_FILL_FLAG);
  const inboxRowFill = useFlag(HTPR_8264_INBOX_ROW_FILL_FLAG);
  const pagesScreen = useFlag(HTPR_7309_PAGES_SCREENS_FLAG);
  const standalonePages = useFlag(HTPR_7298_STANDALONE_PAGES_FLAG);
  const pathname = usePathname();
  const pageActions = useRecoilValue(currentPageActionsAtom);
  const router = useRouter();
  const { toggleAIChatInterface, toggleAnnouncements, toggleLeftSidebar } =
    useGlobalUIState();
  const boardProject = variant === "board" ? currentProject : null;
  const [boardLayout] = useRecoilState(boardLayoutAtom);
  const setShowCommands = useSetRecoilState(showCommandsAtom);
  const setShowLogin = useSetRecoilState(showGuestLoginAtom);
  const { navigateToBoard } = useAppShellSurfaceShortcuts({ listen: false });
  const { openSettings } = useSettingsNavigation();
  const [showFeedback, setShowFeedback] = useState(false);
  const { data: announcementsData } =
    useGetAnnouncements(currentUser.id);
  const announcements = useMemo(
    () => (Array.isArray(announcementsData) ? announcementsData as IAnnouncement[] : []),
    [announcementsData]
  );
  const { data: userPrefs } = useGetUserPreferences();
  const queryClient = useQueryClient();
  const prefetchInbox = useCallback(() => {
    void prefetchInboxQuery(queryClient, currentUser.id);
  }, [currentUser.id, queryClient]);
  const [isGuest, setIsGuest] = useState(false);
  const [expanded, setExpanded] = useRecoilState(appShellRailExpandedAtom);
  const wide = expanded;
  const tooltipLeft = wide ? 136 : 54;
  const hideLeftSidebar = useFlag(HTPR_9686_HIDE_LEFT_SIDEBAR_FLAG);
  const leftSidebar = useLeftSidebarHidden();
  const railHidden = leftSidebar.hidden;

  useEffect(() => setIsGuest(isGuestCookieUser()), []);

  useLayoutEffect(() => {
    document.documentElement.removeAttribute("data-rail");
    document.documentElement.style.setProperty(
      "--app-shell-rail-w",
      appShellRailWidth(railHidden, wide),
    );
  }, [railHidden, wide]);

  const isAnnouncementUnread = useMemo(
    () =>
      !userPrefs?.muteAnnouncements &&
      announcements.some((announcement) => !announcement.readAt),
    [announcements, userPrefs?.muteAnnouncements]
  );

  const onCalendar = pathname?.startsWith("/calendar");
  const onBoard = pathname?.startsWith("/project");
  const onInbox = pathname?.startsWith("/inbox");
  const onSearch = pathname?.startsWith("/search");
  const onTimers = pathname?.startsWith("/time");
  const onAgents = pathname?.startsWith("/agents");

  if (hideLeftSidebar && railHidden) {
    return (
      <button
        onClick={leftSidebar.toggle}
        className={`group fixed left-0 top-1/2 z-sticky flex h-[34px] -translate-y-1/2 w-[16px] items-center justify-center ${graphite2Enabled ? "rounded-r-[4px]" : "rounded-r-[5px]"} text-text-light-gray opacity-50 hover:bg-hover-active hover:text-white-black hover:opacity-100 focus-visible:opacity-100`}
        aria-label="Show left sidebar"
      >
        <><ChevronRight size={14} strokeWidth={1.5} className={defaultIconClass} /><IconoirNavArrowRight size={14} strokeWidth={1.5} className={graphite2IconClass} /></>
        <Tooltip left={22} bottom={-8} text="Show left sidebar" keyCombination={[isApple ? "CMD" : "CTRL", LEFT_SIDEBAR_KEY]} />
      </button>
    );
  }

  return (
    <>
    <aside
      data-inbox-rail={onInbox && inboxRowFill ? "" : undefined}
      className={`app-shell-rail fixed left-0 top-0 z-sticky flex h-[100svh] flex-col border-r-[1.3px] border-light-black-border-1 bg-containerBackground py-2 [@media(max-height:540px)]:overflow-y-auto scrollbar-none ${
        wide ? "w-[130px] items-stretch px-1.5" : "w-[48px] items-center"
      }`}
    >
      <button
        tabIndex={-1}
        onClick={() => setExpanded((prev) => !prev)}
        className={`group relative mb-1 flex h-[20px] items-center text-text-light-gray hover:text-white-black ${
          wide ? "justify-end pr-1" : "justify-center"
        }`}
        aria-label={wide ? "Collapse sidebar" : "Expand sidebar"}
      >
        {wide ? <><ChevronLeft size={16} strokeWidth={1.5} className={defaultIconClass} /><IconoirNavArrowLeft size={16} strokeWidth={1.5} className={graphite2IconClass} /></> : <><ChevronRight size={16} strokeWidth={1.5} className={defaultIconClass} /><IconoirNavArrowRight size={16} strokeWidth={1.5} className={graphite2IconClass} /></>}
        <Tooltip
          left={tooltipLeft}
          bottom={-8}
          text={wide ? "Collapse sidebar" : "Expand sidebar"}
          keyCombination={[RAIL_TOGGLE_KEY]}
        />
      </button>
      <div className={`flex flex-col gap-1 ${wide ? "w-full" : "items-center"}`}>
        <RailItem wide={wide} label="Boards">
          <button
            tabIndex={-1}
            onClick={toggleLeftSidebar}
            className={`group relative flex h-full w-full items-center justify-center ${graphite2Enabled ? "rounded-[4px]" : "rounded-[5px]"} text-text-light-gray hover:text-white-black`}
            aria-label="Your Kanban boards"
          >
            <IconoirSidebar size={18} strokeWidth={1.5} />
            <Tooltip
              left={tooltipLeft}
              bottom={-8}
              text="Switch board"
              keyCombination={[isApple ? "CMD" : "CTRL", "B"]}
            />
          </button>
        </RailItem>

      </div>

      <div className={`mt-3 flex flex-col gap-1 ${wide ? "w-full" : "items-center"}`}>
        <RailItem wide={wide} label="Inbox">
          <Link
            tabIndex={-1}
            className={`group relative flex h-full w-full cursor-pointer items-center justify-center ${graphite2Enabled ? "rounded-[4px]" : "rounded-[5px]"} text-text-light-gray hover:text-white-black ${
              onInbox ? "bg-hover-active !text-white-black" : ""
            }`}
            href="/inbox"
            aria-label="Go to inbox"
            onPointerEnter={prefetchInbox}
            onFocus={prefetchInbox}
            onTouchStart={prefetchInbox}
          >
            <span className="relative flex h-5 w-5 items-center justify-center">
              <><Inbox size={18} strokeWidth={1.5} className={defaultIconClass} /><IconoirMailIn size={18} strokeWidth={1.5} className={graphite2IconClass} /></>
              {notificationsUnseen > 0 && (
                <span className="absolute -right-0.5 -top-0.5 h-[6px] w-[6px] rounded-full bg-[#51A4F1]" />
              )}
            </span>
            <Tooltip left={tooltipLeft} bottom={-8} text="Go to inbox" keyCombination={["1"]} />
          </Link>
        </RailItem>
        <RailItem wide={wide} label="Board">
          <button
            tabIndex={-1}
            onClick={() => navigateToBoard("board")}
            className={`group relative flex h-full w-full items-center justify-center ${graphite2Enabled ? "rounded-[4px]" : "rounded-[5px]"} text-text-light-gray hover:text-white-black ${
              onBoard && boardLayout === "board" ? "bg-hover-active !text-white-black" : ""
            }`}
            aria-label="Board layout"
          >
            <IconoirKanban size={18} strokeWidth={1.5} />
            <Tooltip left={tooltipLeft} bottom={-8} text="Board layout" keyCombination={["2"]} />
          </button>
        </RailItem>
        <RailItem wide={wide} label="Table">
          <button
            tabIndex={-1}
            onClick={() => navigateToBoard("table")}
            className={`group relative flex h-full w-full items-center justify-center ${graphite2Enabled ? "rounded-[4px]" : "rounded-[5px]"} text-text-light-gray hover:text-white-black ${
              onBoard && boardLayout === "table" ? "bg-hover-active !text-white-black" : ""
            }`}
            aria-label="Table layout"
          >
            <IconoirRows size={18} strokeWidth={1.5} />
            <Tooltip left={tooltipLeft} bottom={-8} text="Table layout" keyCombination={["3"]} />
          </button>
        </RailItem>
        {pagesScreen && standalonePages && !isGuest && (
          <RailItem wide={wide} label="Pages">
            <Link href={boardProject ? `/pages?project_id=${boardProject.id}` : "/pages"}
              aria-label="Go to pages"
              onClick={(event) => {
                if (!pageActions?.beforeNavigate || pathname !== `/page/${pageActions.publicId}` || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                void pageActions.beforeNavigate().then(() => router.push("/pages"));
              }}
              className={`group relative flex h-full w-full items-center justify-center ${graphite2Enabled ? "rounded-[4px]" : "rounded-[5px]"} text-text-light-gray hover:text-white-black ${pathname === "/pages" ? "bg-hover-active !text-white-black" : ""}`}>
              <><FileText size={18} strokeWidth={1.5} className={defaultIconClass} /><IconoirPage size={18} strokeWidth={1.5} className={graphite2IconClass} /></>
              <Tooltip left={tooltipLeft} bottom={-8} text="Go to pages" keyCombination={null} />
            </Link>
          </RailItem>
        )}
        <RailItem wide={wide} label="Calendar">
          <button
            tabIndex={-1}
            onClick={() => router.push("/calendar")}
            className={`group relative flex h-full w-full items-center justify-center ${graphite2Enabled ? "rounded-[4px]" : "rounded-[5px]"} text-text-light-gray hover:text-white-black ${
              onCalendar ? "bg-hover-active !text-white-black" : ""
            }`}
            aria-label="Go to calendar"
          >
            <IconoirCalendar size={18} strokeWidth={1.5} />
            <Tooltip left={tooltipLeft} bottom={-8} text="Go to calendar" keyCombination={["4"]} />
          </button>
        </RailItem>
        <RailItem wide={wide} label="AI Chat">
          <button
            tabIndex={-1}
            onClick={toggleAIChatInterface}
            className={`group relative flex h-full w-full items-center justify-center ${graphite2Enabled ? "rounded-[4px]" : "rounded-[5px]"} text-text-light-gray hover:text-white-black`}
            aria-label="AI Chat"
          >
            {graphite2Enabled || (onInbox && inboxRowFill) ? <IconoirChat size={18} strokeWidth={1.5} /> : <IconoirSparks size={18} strokeWidth={1.5} />}
            <Tooltip left={tooltipLeft} bottom={-8} text="AI Chat" keyCombination={["5"]} />
          </button>
        </RailItem>
        <RailItem wide={wide} label="Search">
          {boardProject ? (
            <SearchTasksHeader
              className={`h-full w-full justify-center ${graphite2Enabled ? "rounded-[4px]" : "rounded-[5px]"} text-text-light-gray hover:text-white-black`}
              icon={<IconoirSearch size={18} strokeWidth={1.5} />}
              tooltipPosition={{ left: tooltipLeft, bottom: -8 }}
              keyCombination={["6"]}
              fromProject={boardProject.id}
            />
          ) : (
            <button
              tabIndex={-1}
              onClick={() => router.push("/search")}
              className={`group relative flex h-full w-full items-center justify-center ${graphite2Enabled ? "rounded-[4px]" : "rounded-[5px]"} text-text-light-gray hover:text-white-black ${
                onSearch ? "bg-hover-active !text-white-black" : ""
              }`}
              aria-label="Search"
            >
              <IconoirSearch size={18} strokeWidth={1.5} />
              <Tooltip left={tooltipLeft} bottom={-8} text="Search" keyCombination={["6"]} />
            </button>
          )}
        </RailItem>
        {boardProject?.timeTrackingEnabled && (
          <RailItem wide={wide} label="Timers">
            <button
              tabIndex={-1}
              onClick={() => router.push(globalConstants.timersRoute)}
              className={`group relative flex h-full w-full items-center justify-center ${graphite2Enabled ? "rounded-[4px]" : "rounded-[5px]"} text-text-light-gray hover:text-white-black ${
                onTimers ? "bg-hover-active !text-white-black" : ""
              }`}
              aria-label="Running timers"
            >
              <><Timer size={18} strokeWidth={1.5} className={defaultIconClass} /><IconoirTimer size={18} strokeWidth={1.5} className={graphite2IconClass} /></>
              <Tooltip left={tooltipLeft} bottom={-8} text="Running timers" keyCombination={["7"]} />
            </button>
          </RailItem>
        )}
      </div>

      <div className={`mt-3 flex flex-col ${wide ? "w-full" : "items-center"}`}>
        {sidebarNewTask && (
          <button
            type="button"
            aria-label="New Task"
            onClick={() => setShowCommands({ show: true, mode: CommandMode.Command, paletteTab: "compose" })}
            className={`group relative hidden h-[34px] shrink-0 items-center gap-2 ${graphite2Enabled ? "rounded-[4px]" : "rounded-[5px]"} ${
              newTaskFill ? "bg-white-black text-white-black-inverted" : "bg-shadcn-primary text-primary-foreground"
            } hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-shadcn-primary md:flex ${
              wide ? "w-full justify-start px-[10px]" : "w-[36px] justify-center"
            }`}
          >
            <><Plus size={18} strokeWidth={1.75} className={defaultIconClass} /><IconoirPlus size={18} strokeWidth={1.75} className={graphite2IconClass} /></>
            {wide && <span className="text-content font-medium">New Task</span>}
            <Tooltip left={tooltipLeft} bottom={-8} text="New Task" keyCombination={[isApple ? "CMD" : "CTRL", "J"]} />
          </button>
        )}
      </div>

      <div className={`mt-auto flex flex-col gap-1 pb-1 ${wide ? "w-full" : "items-center"}`}>
        <RailItem wide={wide} label="Agents">
          <Link
            tabIndex={-1}
            href="/agents"
            className={`group relative flex h-full w-full cursor-pointer items-center justify-center ${graphite2Enabled ? "rounded-[4px]" : "rounded-[5px]"} text-text-light-gray hover:text-white-black ${
              onAgents ? "bg-hover-active !text-white-black" : ""
            }`}
            aria-label="Agents"
          >
            <><Bot size={18} strokeWidth={1.5} className={defaultIconClass} /><IconoirCpu size={18} strokeWidth={1.5} className={graphite2IconClass} /></>
            <Tooltip left={tooltipLeft} bottom={-8} text="Agents" keyCombination={[]} />
          </Link>
        </RailItem>
        <RailItem wide={wide} label="Invite">
          <button
            tabIndex={-1}
            onClick={() => setShowCommands({ show: true, mode: CommandMode.InviteMember })}
            className="group relative flex h-full w-full items-center justify-center text-text-light-gray hover:text-white-black"
            aria-label="Invite team members"
          >
            <IconoirUserPlus size={18} strokeWidth={1.5} />
            <Tooltip left={tooltipLeft} bottom={-8} text="Invite team members" keyCombination={[]} />
          </button>
        </RailItem>
        <RailItem wide={wide} label="News">
          <button
            tabIndex={-1}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={toggleAnnouncements}
            className={`group relative flex h-full w-full items-center justify-center hover:text-white-black ${
              isAnnouncementUnread ? "text-white-black" : "text-text-light-gray"
            }`}
            aria-label="Latest updates"
          >
            <span className="relative flex h-5 w-5 items-center justify-center">
              <IconoirRocket size={18} strokeWidth={1.5} />
            </span>
            <Tooltip left={tooltipLeft} bottom={-8} text="Latest updates" keyCombination={[]} />
          </button>
        </RailItem>
        <RailItem wide={wide} label="Feedback">
          <button
            tabIndex={-1}
            onClick={() => setShowFeedback(true)}
            className="group relative flex h-full w-full items-center justify-center text-text-light-gray hover:text-white-black"
            aria-label="Send feedback"
          >
            <IconoirChat size={18} strokeWidth={1.5} />
            <Tooltip left={tooltipLeft} bottom={-8} text="Send feedback" keyCombination={[]} />
          </button>
        </RailItem>
        <RailItem wide={wide} label="Settings">
          <button data-testid="app-shell-settings" aria-label={settingsAccessibleName ? "Settings" : undefined} tabIndex={-1} onClick={() => openSettings()} className="group relative flex h-full w-full items-center justify-center text-text-light-gray hover:text-white-black">
            <IconoirSettings size={18} strokeWidth={1.5} />
            <Tooltip left={tooltipLeft} bottom={-8} text="Settings" keyCombination={["\\"]} />
          </button>
        </RailItem>

        {isGuest &&
          (wide ? (
            <div className="mt-5 flex w-full flex-col gap-1">
              <button
                type="button"
                onClick={() => setShowLogin(true)}
                className={`w-full ${graphite2Enabled ? "rounded-[4px]" : "rounded-[5px]"} py-1 text-left pl-[10px] text-content font-medium text-text-light-gray hover:text-white-black`}
              >
                Log in
              </button>
              <button
                type="button"
                onClick={() => setShowLogin(true)}
                className={`w-full ${graphite2Enabled ? "rounded-[4px]" : "rounded-[5px]"} bg-white-black py-1 !text-left pl-[10px] text-content font-medium text-white-black-inverted hover:opacity-90`}
              >
                Sign up for free
              </button>
              <a
                href="https://hypertask.ai/pricing"
                target="_blank"
                rel="noopener noreferrer"
                className={`w-full ${graphite2Enabled ? "rounded-[4px]" : "rounded-[5px]"} py-1 text-left pl-[10px] text-content font-medium text-text-light-gray hover:text-white-black`}
              >
                Pricing
              </a>
            </div>
          ) : (
            <div className="mt-5 flex flex-col items-center gap-1">
              <RailItem>
                <button
                  tabIndex={-1}
                  onClick={() => setShowLogin(true)}
                  className="group relative flex h-full w-full items-center justify-center text-text-light-gray hover:text-white-black"
                  aria-label="Log in"
                >
                  <><LogIn size={18} strokeWidth={1.5} className={defaultIconClass} /><IconoirLogIn size={18} strokeWidth={1.5} className={graphite2IconClass} /></>
                  <Tooltip left={tooltipLeft} bottom={-8} text="Log in" keyCombination={[]} />
                </button>
              </RailItem>
              <RailItem>
                <button
                  tabIndex={-1}
                  onClick={() => setShowLogin(true)}
                  className="group relative flex h-full w-full items-center justify-center text-text-light-gray hover:text-white-black"
                  aria-label="Sign up for free"
                >
                  <IconoirUserPlus size={18} strokeWidth={1.5} />
                  <Tooltip left={tooltipLeft} bottom={-8} text="Sign up for free" keyCombination={[]} />
                </button>
              </RailItem>
              <RailItem>
                <a
                  tabIndex={-1}
                  href="https://hypertask.ai/pricing"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="group relative flex h-full w-full items-center justify-center text-text-light-gray hover:text-white-black"
                  aria-label="Pricing"
                >
                  <><CreditCard size={18} strokeWidth={1.5} className={defaultIconClass} /><IconoirCreditCard size={18} strokeWidth={1.5} className={graphite2IconClass} /></>
                  <Tooltip left={tooltipLeft} bottom={-8} text="Pricing" keyCombination={[]} />
                </a>
              </RailItem>
            </div>
          ))}
      </div>
    </aside>
    {showFeedback && (
      <FeedbackModal closeHandler={() => setShowFeedback(false)} />
    )}
    </>
  );
};

export default AppShellRail;
