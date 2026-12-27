import type { UserId } from "@/lib/ids";
import "server-only";
import type { FirstScreenFlags } from "./contract";


export async function resolveLayoutFlags(
  userId: UserId | number | null,
  isMobile: boolean,
  candidates: readonly ({ flags: FirstScreenFlags } | null)[] = [],
) {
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
    graphite2Enabled: false,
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
