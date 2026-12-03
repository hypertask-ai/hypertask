import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9620_ACCOUNT_SWITCH_SHORTCUT_FLAG = "htpr-9620-account-switch-shortcut";

export default {
  key: HTPR_9620_ACCOUNT_SWITCH_SHORTCUT_FLAG,
  kind: "feature",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-01",
  description:
    "Ctrl+Shift+1 to Ctrl+Shift+9 switch straight to that signed-in account, in the order the Switch account window lists them. The window and the shortcut list show the keys.",
  releaseRisk: {
    risk: "small",
    reason:
      "Adds a key press for the existing account switch and a hint beside each account. It reuses the same switch call as the Switch account window, and the switch off removes both.",
  },
} as const satisfies FeatureFlagDefinition;
