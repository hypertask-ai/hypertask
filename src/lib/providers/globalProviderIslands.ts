"use client";
import dynamic from "next/dynamic";

export const SwitchAccountModal = dynamic(
  () => import("@/components/Modals/commands/SwitchAccount/SwitchAccountModal"),
  { ssr: false },
);
export const RightSidebar = dynamic(
  () => import("@/components/sidebars/RightSidebar"),
  {
    ssr: false,
  },
);
export const LeftSidebar = dynamic(() => import("@/components/sidebars/leftSidebar"), {
  ssr: false,
});
export const KeyboardShortcuts = dynamic(
  () => import("@/components/sidebars/keyboardShortcuts"),
  { ssr: false },
);
export const GuestLoginModal = dynamic(
  () => import("@/components/Modals/GuestLoginModal"),
  { ssr: false },
);
export const AnnouncementSlideModal = dynamic(
  () => import("@/components/Modals/AnnouncementSlide/AnnouncementSlide"),
  { ssr: false },
);
export const AnnouncementBanner = dynamic(
  () => import("@/components/Modals/AnnouncementBanner/AnnouncementBanner"),
  { ssr: false },
);
export const MobileBlockingOverlay = dynamic(
  () =>
    import("@/components/Modals/MobileBlockingOverlay/MobileBlockingOverlay").then(
      (module) => module.MobileBlockingOverlay,
    ),
  { ssr: false },
);
export const MobileTabBar = dynamic(() => import("@/components/Global/MobileTabBar"));
export const MobileCreateTaskButton = dynamic(
  () => import("@/components/Global/MobileCreateTaskButton"),
);
export const MobilePullDownCommand = dynamic(
  () => import("@/components/Global/MobilePullDownCommand"),
  { ssr: false },
);
export const HypertasksCommands = dynamic(() => import("@/components/commands"), {
  ssr: false,
});
export const BottomSettingsQuickTips = dynamic(
  () => import("@/components/Global/BottomSettings_QuickTips"),
);
export const CookieConsentBanner = dynamic(
  () => import("@/components/Global/CookieConsentBanner"),
  { ssr: false },
);
export const CreateTaskGlobally = dynamic(
  () => import("@/components/Modals/CreateTaskGloballyModal"),
  {
    ssr: false,
  },
);
export const ScrollSettings = dynamic(
  () => import("@/components/Modals/ScrollSettings/ScrollSettings"),
  {
    ssr: false,
  },
);
export const McpTokenModal = dynamic(
  () => import("@/components/Modals/McpToken/McpTokenModal"),
  { ssr: false },
);
export const Announcements = dynamic(() => import("@/components/sidebars/Announcements"), {
  ssr: false,
});
export const ReactQueryDevtools =
  process.env.NODE_ENV === "development"
    ? dynamic<{ initialIsOpen?: boolean }>(
        () =>
          import("@tanstack/react-query-devtools").then(
            (mod) => mod.ReactQueryDevtools,
          ),
        { ssr: false },
      )
    : null;
