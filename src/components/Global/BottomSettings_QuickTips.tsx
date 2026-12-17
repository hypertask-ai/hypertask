import {
  isAiChatSidebarModeAtom,
  isXScrollOnKanbanAtom,
  showAIChatInterfaceAtom,
  showCommandsAtom,
  showQuickTipsAtom,
  appShellRailAtom,
  currentUserAtom,
} from "@/store";
import React, { useContext, useEffect, useMemo, useRef, useState } from "react";
import { Settings, X } from "lucide-react";
import { useRecoilState, useRecoilValue } from "@/lib/state";
import { useAiChatMainContentLayout } from "@/hooks/MultiPages/AIChat/useAiChatMainContentLayout";
import Tooltip from "../Common/Tooltip";
import { usePathname, useSearchParams } from "next/navigation";
import {
  getLearnTutorialStorageKey,
  isLearnTutorialEligiblePath,
} from "@/lib/tutorial/learnTutorialState";
import {
  HTCTipsConstants,
  InboxPageTipsConstants,
  KanbanTipsConstants,
  KanbanTipsTidyConstants,
  SearchPageTipsConstants,
  TaskDetailTipsConstants,
} from "./ConstantsQuickTips";
import { ITips } from "@/models/model";
import { MobileViewContext } from "@/lib/contexts/mobileContext";
import { useDeviceContext } from "@/lib/contexts/deviceContext";
import { useGetUserPreferences } from "@/hooks/General/useGetUserPreferences";
import UnseenLogo from "@/assets/test.png";
import SeenLogo from "@/assets/output-onlinetools 1.png";
import Image from "next/image";
import { IAnnouncement } from "@/models/Announcements/model";
import KBDElement from "../Common/kbd";
import HTCLogo from "@/assets/HTC_without_text.png";
import useHypertasksRecoilStates from "@/hooks/RecoilRoot/useHypertasksRecoilStates";
import useDarkMode from "@/hooks/MultiPages/HTC/useDarkMode";
import AIWriterButton from "../Common/AIWriterButton";
import { useGlobalUIState } from "../ProviderGlobal/useGlobalUIState";
import { useSettingsNavigation } from "../Modals/Settings/settingsNavigation";
import { tooltipConfig } from "@/lib/configs/tooltip.config";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_9018_QUICK_TIPS_FLAG } from "@/lib/flags/definitions/htpr-9018-quick-tips";
import { HTPR_9005_LIGHTNING_DOOR_FLAG } from "@/lib/flags/definitions/htpr-9005-lightning-door";
import CommandDoorButton from "../Common/CommandDoorButton";
import { CLASS_NAME_CONSTANTS } from "@/lib/configs/general.config";

const cn = (...classes: (string | boolean | undefined)[]) =>
  classes.filter(Boolean).join(" ");

interface CircularActionButtonProps {
  onClick: () => void;
  icon?:
  | React.ReactNode
  | {
    src: string;
    width: number;
    height: number;
    alt?: string;
  };
  tooltipText?: string;
  keyCombination?: string[];
  tooltipPosition?: {
    left?: number;
    bottom?: number;
  };
  className?: string;
  variant?: "icon" | "image";
  as?: "button" | "div";
  children?: React.ReactNode;
}

const CircularActionButton: React.FC<CircularActionButtonProps> = ({
  onClick,
  icon,
  tooltipText,
  keyCombination,
  tooltipPosition = { left: -54, bottom: 30 },
  className,
  variant = "icon",
  as = "button",
  children,
}) => {
  const baseClasses = cn(
    "floating-action-button relative bg-active-elementBg group w-fit rounded-full [.ht-square-corners_&]:rounded-[4px] self-end mb-[1rem] mr-[1rem] cursor-pointer",
    variant === "icon" ? "p-[6px]" : "px-[8px] py-[6px]",
    className
  );

  const renderIcon = () => {
    if (React.isValidElement(icon)) {
      return icon;
    } else if (typeof icon === "object" && icon && "src" in icon) {
      return (
        <Image
          src={icon.src}
          width={icon.width}
          height={icon.height}
          alt={icon.alt || ""}
        />
      );
    }
    return children;
  };

  const Component = as;

  return (
    <Component
      tabIndex={-1}
      className={baseClasses}
      onClick={onClick}
      {...(tooltipText ? { "aria-label": tooltipText } : {})}
    >
      {renderIcon()}
      {tooltipText && (
        <Tooltip
          left={tooltipPosition.left!}
          bottom={tooltipPosition.bottom!}
          text={tooltipText}
          keyCombination={keyCombination || []}
        />
      )}
    </Component>
  );
};

const BottomSettings_QuickTips = ({
  announcements,
}: {
  announcements: any;
}) => {
  const boardTips = KanbanTipsConstants.flatMap(tip => tip.hint === "add task"
    ? [tip, { key: ["N"], hint: "quick add" }]
    : [tip]);
  const tidyBoardTips = KanbanTipsTidyConstants.map(tip => tip.hint === "quick add"
    ? { ...tip, key: ["N"] }
    : tip);
  const mbl = useContext(MobileViewContext);
  const pathname = usePathname();
  const { toggleShowCommands } = useHypertasksRecoilStates();
  const lightningDoorEnabled = useFlag(HTPR_9005_LIGHTNING_DOOR_FLAG);
  const isApple = useDeviceContext();
  const { effectiveTheme } = useDarkMode();
  const [showAiChatInterface] = useRecoilState(showAIChatInterfaceAtom);
  const [isSidebarMode] = useRecoilState(isAiChatSidebarModeAtom);
  const { sidebarRightOffsetPx } = useAiChatMainContentLayout();
  const appShellRailOn = useRecoilValue(appShellRailAtom) && !mbl;

  const {
    toggleAIChatInterface,
    toggleAnnouncements: toggleShowAnnouncements,
  } = useGlobalUIState();
  const { openSettings } = useSettingsNavigation();

  const { data: userPrefs } = useGetUserPreferences();
  const isAnnouncementUnread = useMemo(
    () =>
      !userPrefs?.muteAnnouncements &&
      announcements?.some((ann: IAnnouncement) => !ann.readAt),
    [announcements, userPrefs?.muteAnnouncements]
  );
  if (
    pathname?.startsWith("/onboarding") ||
    pathname?.startsWith("/trial-plan-confirmation") ||
    pathname?.startsWith("/login")
  )
    return <></>;

  if (mbl) return <></>;

  return (
    <>
      {!appShellRailOn &&
        (!showAiChatInterface || (showAiChatInterface && isSidebarMode)) && (
        <div
          style={{
            bottom: `calc(40px + var(--notif-banner-h, 0px))`,
            right: sidebarRightOffsetPx,
          }}
          className={`h-fit flex flex-col fixed z-menu w-fit`}
        >
          <div
            onClick={toggleShowAnnouncements}
            className={`flex ${isAnnouncementUnread ? "pl-2 py-1 pr-1" : "p-1"
              } items-center  cursor-pointer rounded-full [.ht-square-corners_&]:rounded-[4px] bg-active-elementBg w-fit  self-end mr-[1rem] mb-[0.75rem]`}
          >
            {isAnnouncementUnread ? (
              <span className="ml-1 text-white-black text-content">New</span>
            ) : (
              <></>
            )}
            <Image
              src={isAnnouncementUnread ? UnseenLogo.src : SeenLogo.src}
              alt=""
              className="text-white-black   "
              height={24}
              width={24}
            />
          </div>
          {!showAiChatInterface && (
            <CircularActionButton
              onClick={toggleAIChatInterface}
              className="p-0 !w-[34px] h-[34px]"
              tooltipPosition={tooltipConfig.settings.ai_chat_button}
            >
              <AIWriterButton
                className="floating-ai-icon p-[4px]"
                onToggle={toggleAIChatInterface}
                tooltipPosition={tooltipConfig.settings.ai_chat_button}
                customKeyCombination={[
                  `${!isApple ? "CTRL" : "CMD"}`,
                  "SHIFT",
                  "?",
                ]}
                tooltipText="AI Chat"
              />
            </CircularActionButton>
          )}

          {lightningDoorEnabled ? (
            <CommandDoorButton
              variant="bar"
              ariaLabel="Quick commands"
              className={`${CLASS_NAME_CONSTANTS.BOTTOM_HTC} bg-active-elementBg self-end mb-[1rem] mr-[1rem] text-white-black`}
              tooltipLeft={tooltipConfig.settings.htc_button.left}
              tooltipBottom={tooltipConfig.settings.htc_button.bottom}
              onClick={(event) => {
                event.stopPropagation();
                toggleShowCommands();
              }}
            />
          ) : null}
          {!lightningDoorEnabled && (
          <CircularActionButton
            className={CLASS_NAME_CONSTANTS.BOTTOM_HTC}
            onClick={toggleShowCommands}
            icon={{
              src: effectiveTheme
                ? effectiveTheme !== "dark"
                  ? HTCLogo.src
                  : "/loginLogoMain.png"
                : "/loginLogoMain.png",
              width: 18,
              height: 14,
              alt: "",
            }}
            tooltipText="Hypertask Command"
            keyCombination={[`${!isApple ? "CTRL" : "CMD"}`, "K"]}
            tooltipPosition={tooltipConfig.settings.htc_button}
            variant="image"
          />
          )}

          <CircularActionButton
            onClick={() => openSettings()}
            className="right-sidebar-toggle"
            icon={
              <Settings size={20} strokeWidth={1.75} fill="none" className="text-white-black" />
            }
            tooltipText="Settings"
            keyCombination={["\\"]}
            tooltipPosition={tooltipConfig.settings.gear_button}
          />
        </div>
      )}

      {!mbl && <QuickTips boardTips={boardTips} tidyBoardTips={tidyBoardTips} />}
    </>
  );
};

const QuickTips = ({ boardTips, tidyBoardTips }: { boardTips: ITips[]; tidyBoardTips: ITips[] }) => {
  const pathname = usePathname();
  const tidyQuickTips = useFlag(HTPR_9018_QUICK_TIPS_FLAG);
  const searchParams = useSearchParams();
  const tutorialRequested = searchParams?.get("tutorial") === "1";
  const [tutorialStored, setTutorialStored] = useState(false);
  const currentUser = useRecoilValue(currentUserAtom);
  const storageKey = currentUser?.id
    ? getLearnTutorialStorageKey(currentUser.id)
    : null;
  const tutorialEligible = isLearnTutorialEligiblePath(pathname ?? "");
  const mbl = useContext(MobileViewContext);
  const appShellRailOn = useRecoilValue(appShellRailAtom) && !mbl;
  const [showCommands, setShowCommands] = useRecoilState(showCommandsAtom);
  const [showQuickTips, setShowQuickTips] = useRecoilState(showQuickTipsAtom);
  useEffect(() => {
    setTutorialStored(
      Boolean(storageKey && window.sessionStorage.getItem(storageKey)),
    );
  }, [pathname, storageKey, tutorialRequested]);

  const tutorialActive =
    tutorialEligible && (tutorialRequested || tutorialStored);
  if (tutorialActive) return <></>;
  if (!showQuickTips) return <></>;

  function toggleQuickTips() {
    setShowQuickTips(false);
  }

  if (showCommands.show) {
    return (
      <TipsComp tips={HTCTipsConstants} toggleQuickTips={toggleQuickTips} appShellRailOn={appShellRailOn} />
    );
  }
  if (pathname?.startsWith("/project") || pathname?.startsWith("/demo")) {
    return (
      <TipsComp tips={tidyQuickTips ? tidyBoardTips : boardTips} toggleQuickTips={toggleQuickTips} appShellRailOn={appShellRailOn} />
    );
  } else if (pathname?.startsWith("/detail")) {
    return (
      <TipsComp
        tips={TaskDetailTipsConstants}
        toggleQuickTips={toggleQuickTips}
        appShellRailOn={appShellRailOn}
      />
    );
  } else if (pathname?.startsWith("/search")) {
    return (
      <TipsComp
        tips={SearchPageTipsConstants}
        toggleQuickTips={toggleQuickTips}
        appShellRailOn={appShellRailOn}
      />
    );
  } else if (pathname?.startsWith("/inbox")) {
    return (
      <TipsComp
        tips={InboxPageTipsConstants}
        toggleQuickTips={toggleQuickTips}
        appShellRailOn={appShellRailOn}
      />
    );
  } else return <></>;
};

const TipsComp = ({
  tips,
  toggleQuickTips,
  appShellRailOn = false,
}: {
  tips: ITips[];
  toggleQuickTips: () => void;
  appShellRailOn?: boolean;
}) => {
  const isApple = useDeviceContext();
  const tidyQuickTips = useFlag(HTPR_9018_QUICK_TIPS_FLAG);
  const barRef = useRef<HTMLDivElement>(null);
  const pathanme = usePathname();
  const { toggleShowCommands, openShortcuts } = useHypertasksRecoilStates();
  const { mainContentWidth } = useAiChatMainContentLayout();
  const [hasHorizontalScrollbar, setHasHorizontalScrollbar] = useRecoilState(
    isXScrollOnKanbanAtom
  );
  const bottom = `calc(${appShellRailOn ? 0 : hasHorizontalScrollbar && pathanme?.startsWith("/project") ? 12 : 0}px + var(--notif-banner-h, 0px))`;
  useEffect(() => {
    if (!barRef.current) return;

    const bar = barRef.current;
    const updateHeight = () => {
      const height = bar.getBoundingClientRect().height;
      document.documentElement.style.setProperty("--quick-tips-h", `${height}px`);
      document.documentElement.style.setProperty(
        "--quick-tips-clearance",
        height > 0 ? `calc(${height}px + ${bottom} + 8px)` : "20px"
      );
    };
    updateHeight();
    const observer = new ResizeObserver(updateHeight);
    observer.observe(bar);

    return () => {
      observer.disconnect();
      document.documentElement.style.removeProperty("--quick-tips-h");
      document.documentElement.style.removeProperty("--quick-tips-clearance");
    };
  }, [bottom]);

  const renderShortcut = (x: string) => {
    if (x.toLowerCase() === "ctrl") {
      if (isApple) return "CMD";
      else return "CTRL";
    } else return x;
  };

  return (
    <div
      ref={barRef}
      style={{
        bottom,
        position: "fixed",
        zIndex: 299,
        left: appShellRailOn ? "var(--app-shell-rail-w, 48px)" : 0,
        width: appShellRailOn
          ? `calc(${mainContentWidth === "100%" ? "100%" : mainContentWidth} - var(--app-shell-rail-w, 48px))`
          : mainContentWidth,
      }}
      className={`quick-tips-bar xs:hidden lg:flex bg-active-list-element items-center text-content ${tidyQuickTips ? "px-3 py-1 rounded-[4px]" : "p-2 py-[2px]'"} ${pathanme?.startsWith("/project") ? "mb-0" : "mb-0"}`}
    >
      <div
        className="flex justify-center items-center flex-1 min-w-0 flex-nowrap overflow-hidden whitespace-nowrap gap-[2px]"
        style={{
          maskImage:
            "linear-gradient(to right, transparent, black 32px, black calc(100% - 32px), transparent)",
          WebkitMaskImage:
            "linear-gradient(to right, transparent, black 32px, black calc(100% - 32px), transparent)",
        }}
      >
        {tips.map((tip, index) => {
          const isCommandCenter = tip.hint === "command center";
          const itemClasses = `flex items-center justify-center gap-[8px] ${
            isCommandCenter ? "cursor-pointer hover:opacity-80" : ""
          }`;
          const content = (
            <>
              {tip.key && tip.key.length > 0 && (
                <div
                  className="flex gap-[4px] items-center justify-center"
                >
                  {tip.key.map((tKey, tIndex) => (
                    <KBDElement
                      key={`${tIndex}-quicktips`}
                      className={
                        tidyQuickTips
                          ? "rounded-sm border-0 bg-label-span px-[5px] py-[2px] font-sans text-micro font-medium leading-none text-white-black"
                          : "bg-[var(--bg-quick-tip-key)] py-auto px-[6.25px] text-meta leading-[var(--leading-quick-tip-key)] font-semibold h-[20px] flex items-center justify-center mx-[0px] pt-[0px]"
                      }
                      content={renderShortcut(tKey)}
                    />
                  ))}
                </div>
              )}
              <span className=" text-white-black first-letter:capitalize font-normal text-content leading-[21px]">
                {tip.hint}
              </span>
            </>
          );
          return (
            <React.Fragment key={`${tip.startText ?? ""}-${tip.hint}-${index}`}>
              {tip.startText && (
                <span className="text-white-black first-letter:capitalize font-normal text-content leading-normal mr-1">
                  {tip.startText}
                </span>
              )}
              {isCommandCenter ? (
                <button
                  type="button"
                  aria-label="Command center"
                  className={`${itemClasses} appearance-none border-0 bg-transparent p-0 m-0 font-[inherit] leading-[inherit] text-[inherit]`}
                  onClick={toggleShowCommands}
                >
                  {content}
                </button>
              ) : (
                <div className={itemClasses}>{content}</div>
              )}
              {index < tips.length - 1 && tidyQuickTips && (
                <div className="mx-2 h-[14px] w-px shrink-0 bg-white-black opacity-20" />
              )}
              {index < tips.length - 1 && !tidyQuickTips && (
                <div className="bg-text-light-gray h-[4px] w-[4px] rounded-full [.ht-square-corners_&]:rounded-[4px] mx-[4px]" />
              )}
            </React.Fragment>
          );
        })}
      </div>

      {tidyQuickTips && (
        <>
          <div className="mx-2 h-[14px] w-px shrink-0 bg-white-black opacity-20" />
          <button
            type="button"
            onClick={openShortcuts}
            className="shrink-0 cursor-pointer text-meta text-[var(--color-rich-text-link)] hover:underline"
          >
            All shortcuts
          </button>
        </>
      )}

      <X size={18}
        className="cursor-pointer text-white-black text-subheading font-bold"
        onClick={toggleQuickTips}
        strokeWidth={1.75}
      />
    </div>
  );
};

export default BottomSettings_QuickTips;
