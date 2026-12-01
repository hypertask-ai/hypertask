export const LEFT_SIDEBAR_KEY = "\\";
export const LEFT_SIDEBAR_TOGGLE_EVENT = "ht-left-sidebar-toggle";

type ShortcutEvent = Pick<KeyboardEvent, "code" | "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "isComposing">;

export const isLeftSidebarShortcut = (event: ShortcutEvent, isApple: boolean) =>
  (event.code === "Backslash" || event.key === LEFT_SIDEBAR_KEY) &&
  (isApple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
  !event.altKey && !event.shiftKey && !event.isComposing;

export const isLeftSidebarHidden = (enabled: boolean, saved: boolean | null | undefined) =>
  enabled && saved === true;

export const appShellRailWidth = (hidden: boolean, wide: boolean) =>
  hidden ? "0px" : wide ? "130px" : "48px";

export const leftSidebarCommandName = (hidden: boolean) =>
  hidden ? "Show left sidebar" : "Hide left sidebar";

export const isRailHiddenOnPage = () =>
  typeof document !== "undefined" &&
  document.documentElement?.style.getPropertyValue("--app-shell-rail-w") === "0px";
