import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10616_SIDEBAR_ACCOUNT_AVATAR_FLAG = "htpr-10616-sidebar-account-avatar";

export default {
  key: HTPR_10616_SIDEBAR_ACCOUNT_AVATAR_FLAG,
  kind: "feature",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-25",
  description:
    "Shows your own picture at the bottom of the left sidebar instead of the Settings gear. Clicking it opens Switch account in the wide Ctrl+K style window, with full emails, a filter, Add account and Settings. Switching by keyboard shows a short confirmation.",
  releaseRisk: {
    risk: "new",
    reason:
      "Replaces the sidebar Settings gear and redesigns the Switch account window. Off keeps the gear, the narrow window and silent keyboard switching.",
  },
} as const satisfies FeatureFlagDefinition;
