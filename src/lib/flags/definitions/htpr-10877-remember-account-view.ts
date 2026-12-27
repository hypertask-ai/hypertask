import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10877_REMEMBER_ACCOUNT_VIEW_FLAG = "htpr-10877-remember-account-view";

export default {
  key: HTPR_10877_REMEMBER_ACCOUNT_VIEW_FLAG,
  kind: "improvement",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-26",
  description:
    "On returns each signed-in account to the page it was last on when you switch with the Switch account window or Ctrl+Shift+1 to 9. Off always opens the Inbox after a switch.",
  releaseRisk: {
    risk: "new",
    highRisk: "access",
    reason:
      "Changes where every account switch lands and stores each account's last in-app address in this browser. Off opens the Inbox and stores nothing.",
    harmEvidence: {
      harm: "auth-bypass",
      scenario:
        "Restoring a page the target account cannot open would trigger the automatic board account switch, so the person reads and writes as the wrong account.",
    },
  },
} as const satisfies FeatureFlagDefinition;
