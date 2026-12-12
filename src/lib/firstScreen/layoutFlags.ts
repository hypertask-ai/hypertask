import "server-only";
import { featureFlagsForUser, RETIRED_FEATURE_FLAG_KEYS } from "@/lib/flags";
import {
  HTPR_7978_AI_CHIP_EVENTS_FLAG, HTPR_7328_ROUNDED_THEME_FLAG, HTPR_7627_TICKET_FIRST_SCREEN_FLAG, HTPR_7530_KEEP_AI_CHAT_CLOSED_FLAG,
} from "@/lib/flags/keys";
import { HTPR_8054_GRAPHITE_2_FLAG } from "@/lib/flags/definitions/htpr-8054-graphite-2";
import { HTPR_7650_AI_CHAT_OPEN_SWITCHES_FLAG } from "@/lib/flags/definitions/htpr-7650-ai-chat-open-switches";
import { HTPR_8088_MANUAL_CHAT_FLAG } from "@/lib/flags/definitions/htpr-8088-manual-chat";
import { HTPR_8710_RESTORE_THEMES_FLAG, themeFlagKeys } from "@/lib/themeFlags";
import type { FirstScreenFlags } from "./contract";

const layoutFlagKeys = {
  ticketShellEnabled: HTPR_7627_TICKET_FIRST_SCREEN_FLAG,
  chipEventsFlag: HTPR_7978_AI_CHIP_EVENTS_FLAG,
  keepAiChatClosed: HTPR_7530_KEEP_AI_CHAT_CLOSED_FLAG,
  manualChat: HTPR_8088_MANUAL_CHAT_FLAG,
  autoOpenSwitches: HTPR_7650_AI_CHAT_OPEN_SWITCHES_FLAG,
  roundedEnabled: HTPR_7328_ROUNDED_THEME_FLAG,
  graphite2Enabled: HTPR_8054_GRAPHITE_2_FLAG,
  restore: HTPR_8710_RESTORE_THEMES_FLAG,
  ...themeFlagKeys,
};

export async function resolveLayoutFlags(
  userId: number | null,
  isMobile: boolean,
  candidates: readonly ({ flags: FirstScreenFlags } | null)[] = [],
) {
  const accountId = userId ?? -1;
  const seed = candidates.find(candidate => candidate?.flags.accountId === accountId &&
    Object.values(layoutFlagKeys).every(key => typeof candidate.flags.values[key] === "boolean"));
  const values = seed?.flags.values ?? await featureFlagsForUser(accountId);
  const enabled = (key: string) => !RETIRED_FEATURE_FLAG_KEYS.has(key) && values[key] === true;
  const sidebarFirstPaint = userId !== null;
  const restore = enabled(layoutFlagKeys.restore);

  return {
    phoneZoom: isMobile,
    ticketShellEnabled: enabled(layoutFlagKeys.ticketShellEnabled),
    chipEventsFlag: enabled(layoutFlagKeys.chipEventsFlag),
    sidebarFirstPaint,
    keepAiChatClosed: sidebarFirstPaint && enabled(layoutFlagKeys.keepAiChatClosed),
    manualChat: sidebarFirstPaint && enabled(layoutFlagKeys.manualChat),
    autoOpenSwitches: sidebarFirstPaint && enabled(layoutFlagKeys.autoOpenSwitches),
    roundedEnabled: enabled(layoutFlagKeys.roundedEnabled),
    graphite2Enabled: enabled(layoutFlagKeys.graphite2Enabled),
    visibility: {
      restore, loaded: true,
      system: restore && enabled(themeFlagKeys.system),
      porcelain: restore && enabled(themeFlagKeys.porcelain),
      graphite: restore && enabled(themeFlagKeys.graphite),
      amoled: restore && enabled(themeFlagKeys.amoled),
      dia: restore && enabled(themeFlagKeys.dia),
    },
    flagReaderSubscribe: true,
    firstVisitFlagSeedFlag: userId !== null,
  };
}
