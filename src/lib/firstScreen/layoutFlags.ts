import "server-only";
import { featureFlagsForUser, RETIRED_FEATURE_FLAG_KEYS } from "@/lib/flags";
import {
  HTPR_7978_AI_CHIP_EVENTS_FLAG, HTPR_7328_ROUNDED_THEME_FLAG,
  HTPR_9932_DEFER_STARTUP_EXTRAS_FLAG,
} from "@/lib/flags/keys";
import { HTPR_8054_GRAPHITE_2_FLAG } from "@/lib/flags/definitions/htpr-8054-graphite-2";
import { HTPR_8710_RESTORE_THEMES_FLAG, themeFlagKeys } from "@/lib/themeFlags";
import type { FirstScreenFlags } from "./contract";

const layoutFlagKeys = {
  chipEventsFlag: HTPR_7978_AI_CHIP_EVENTS_FLAG,
  roundedEnabled: HTPR_7328_ROUNDED_THEME_FLAG,
  graphite2Enabled: HTPR_8054_GRAPHITE_2_FLAG,
  restore: HTPR_8710_RESTORE_THEMES_FLAG,
  deferStartupExtras: HTPR_9932_DEFER_STARTUP_EXTRAS_FLAG,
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
    ticketShellEnabled: true,
    chipEventsFlag: enabled(layoutFlagKeys.chipEventsFlag),
    deferStartupExtras: enabled(layoutFlagKeys.deferStartupExtras),
    sidebarFirstPaint,
    keepAiChatClosed: sidebarFirstPaint,
    manualChat: sidebarFirstPaint,
    autoOpenSwitches: sidebarFirstPaint,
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
