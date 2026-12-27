import type { UserId } from "@/lib/ids";
import "server-only";
import { featureFlagsForUser, RETIRED_FEATURE_FLAG_KEYS } from "@/lib/flags";
import { HTPR_8054_GRAPHITE_2_FLAG } from "@/lib/flags/definitions/htpr-8054-graphite-2";
import type { FirstScreenFlags } from "./contract";

const layoutFlagKeys = {
  graphite2Enabled: HTPR_8054_GRAPHITE_2_FLAG,
};

export async function resolveLayoutFlags(
  userId: UserId | number | null,
  isMobile: boolean,
  candidates: readonly ({ flags: FirstScreenFlags } | null)[] = [],
) {
  const accountId = userId ?? -1;
  const seed = candidates.find(candidate => candidate?.flags.accountId === accountId &&
    Object.values(layoutFlagKeys).every(key => typeof candidate.flags.values[key] === "boolean"));
  const values = seed?.flags.values ?? await featureFlagsForUser(accountId);
  const enabled = (key: string) => !RETIRED_FEATURE_FLAG_KEYS.has(key) && values[key] === true;
  const sidebarFirstPaint = userId !== null;

  return {
    phoneZoom: isMobile,
    ticketShellEnabled: true,
    chipEventsFlag: true,
    sidebarFirstPaint,
    keepAiChatClosed: sidebarFirstPaint,
    manualChat: sidebarFirstPaint,
    autoOpenSwitches: sidebarFirstPaint,
    roundedEnabled: false,
    graphite2Enabled: enabled(layoutFlagKeys.graphite2Enabled),
    visibility: {
      restore: true, loaded: true,
      system: true,
      porcelain: true,
      graphite: true,
      amoled: true,
      dia: true,
    },
    flagReaderSubscribe: true,
    firstVisitFlagSeedFlag: userId !== null,
  };
}
