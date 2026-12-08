import { hasFirstScreenDisplayPreferences, type FirstScreenDisplayPreferences } from "./contract";
import { AI_CHAT_SIDEBAR_MIN_PX } from "@/lib/configs/style.config";
import { DEFAULT_TABLE_COLUMNS, TABLE_COLUMN_KEYS } from "@/utils/helperFunctions/Views/TableColumnsHelperFunctions";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_9961_DISPLAY_TYPE_BOUNDARY_FLAG } from "@/lib/flags/keys";

export const BOARD_DISPLAY_COOKIE = "ht_board_display_v1";
export type BoardDisplaySurface = {
  isMobile: boolean;
  inbox?: { nudgeDismissed: boolean; pushPermission: NotificationPermission; pushEnabled: boolean };
  board: {
    railOn: boolean;
    showEmptyViewTabs: boolean;
    hiddenViewTabIds: Record<string, boolean>;
    viewTabsOrder: Record<string, string[]>;
    tableColumns: string[];
    tableWidths: Record<string, number>;
    tableTitleWrap: boolean;
    openChat: boolean;
    keepChatClosed?: boolean;
    chatSuppressed: boolean;
    chatPinned: boolean;
    chatWidth?: number;
    chatSidebarMode?: boolean;
  };
};

export type SavedCookieBoardDisplay = FirstScreenDisplayPreferences & BoardDisplaySurface & { displaySource: "cookie" };
export type ServerFallbackBoardDisplay = FirstScreenDisplayPreferences & BoardDisplaySurface & { displaySource: "server-default" };
export type BoardDisplay = SavedCookieBoardDisplay | ServerFallbackBoardDisplay;

export const isSavedCookieDisplay = (display: BoardDisplay): display is SavedCookieBoardDisplay => display.displaySource === "cookie";

export type DisplaySeeder = (display: BoardDisplay) => SavedCookieBoardDisplay | null;

export const enforcedDisplaySeeder: DisplaySeeder = (display) => (isSavedCookieDisplay(display) ? display : null);

export const legacyDisplaySeeder: DisplaySeeder = (display) =>
  (isSavedCookieDisplay(display) ? display : { ...display, displaySource: "cookie" });

export function useSeedableDisplay(display: BoardDisplay | null): SavedCookieBoardDisplay | null {
  const enforceDisplayTypeBoundary = useFlag(HTPR_9961_DISPLAY_TYPE_BOUNDARY_FLAG);
  if (!display) return null;
  return enforceDisplayTypeBoundary ? enforcedDisplaySeeder(display) : legacyDisplaySeeder(display);
}

const DISPLAY_THEMES = ["porcelain", "graphite", "graphite-2", "amoled", "dia"] as const;
const MOBILE_USER_AGENT = /Mobi|Android|iPhone|iPad|iPod/i;

export function requestShowsMobile(requestHeaders: { get(name: string): string | null }): boolean {
  return requestHeaders.get("sec-ch-ua-mobile") === "?1" || MOBILE_USER_AGENT.test(requestHeaders.get("user-agent") ?? "");
}

export function defaultBoardDisplay(accountId: number, opts: { isMobile?: boolean; theme?: string } = {}): ServerFallbackBoardDisplay {
  const isMobile = opts.isMobile === true;
  const theme = DISPLAY_THEMES.find((candidate) => candidate === opts.theme) ?? "porcelain";
  return {
    version: 1, accountId, timeZone: "UTC", locale: "en-US", boardLayout: "board", theme,
    displaySource: "server-default", railCollapsed: true, quickTips: true, draftsFirst: false, isMobile,
    inbox: { nudgeDismissed: false, pushPermission: "default", pushEnabled: false },
    board: {
      railOn: true, showEmptyViewTabs: false, hiddenViewTabIds: {}, viewTabsOrder: {},
      tableColumns: [...DEFAULT_TABLE_COLUMNS], tableWidths: {}, tableTitleWrap: true,
      openChat: false, keepChatClosed: true, chatSuppressed: false, chatPinned: false,
    },
  };
}

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const identifier = (value: string) => /^[a-zA-Z0-9_:-]{1,100}$/.test(value);
export function parseBoardDisplay(value: string | undefined, accountId: number, { desktopChat = false }: { desktopChat?: boolean } = {}): SavedCookieBoardDisplay | null {
  try {
    if (!value || value.length > 3800) return null;
    const display = JSON.parse(value) as FirstScreenDisplayPreferences & BoardDisplaySurface;
    if (!hasFirstScreenDisplayPreferences(display, accountId) || typeof display.isMobile !== "boolean" || !record(display.board)) return null;
    const b = display.board;
    if (![b.railOn, b.showEmptyViewTabs, b.tableTitleWrap, b.openChat, b.chatSuppressed, b.chatPinned].every(v => typeof v === "boolean") ||
        !record(b.hiddenViewTabIds) || !Object.entries(b.hiddenViewTabIds).every(([k, v]) => identifier(k) && typeof v === "boolean") ||
        !record(b.viewTabsOrder) || !Object.entries(b.viewTabsOrder).every(([k, v]) => /^\d+$/.test(k) && Array.isArray(v) && v.every(id => typeof id === "string" && identifier(id))) ||
        !Array.isArray(b.tableColumns) || !b.tableColumns.length || !b.tableColumns.every(key =>
          typeof key === "string" && ((TABLE_COLUMN_KEYS as readonly string[]).includes(key) || /^customField:[a-zA-Z0-9-]{1,100}$/.test(key))) ||
        !record(b.tableWidths) || !Object.entries(b.tableWidths).every(([k, v]) => typeof v === "number" && Number.isFinite(v) && v >= 40 && v <= 2000 &&
          ((TABLE_COLUMN_KEYS as readonly string[]).includes(k) || /^customField:[a-zA-Z0-9-]{1,100}$/.test(k)))) return null;
    if ((b.keepChatClosed !== undefined && typeof b.keepChatClosed !== "boolean") ||
        (b.chatWidth !== undefined && (typeof b.chatWidth !== "number" || !Number.isFinite(b.chatWidth) || b.chatWidth < AI_CHAT_SIDEBAR_MIN_PX || b.chatWidth > 2000)) ||
        (b.chatSidebarMode !== undefined && typeof b.chatSidebarMode !== "boolean")) return null;
    if (!display.isMobile && (b.chatPinned || (b.openChat && !b.chatSuppressed)) &&
        (!desktopChat || b.chatWidth === undefined || b.chatSidebarMode === undefined)) return null;
    return { ...display, displaySource: "cookie" };
  } catch {
    return null;
  }
}
