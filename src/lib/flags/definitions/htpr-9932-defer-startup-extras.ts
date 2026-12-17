import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9932_DEFER_STARTUP_EXTRAS_FLAG = "htpr-9932-defer-startup-extras";

export default {
  key: HTPR_9932_DEFER_STARTUP_EXTRAS_FLAG,
  kind: "improvement",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-16",
  description: "Skips analytics session replay for accounts that do not record sessions, loads the editor drag handle only on editable desktop editors, and keeps rare inbox dialogs closed until you open them.",
  releaseRisk: {
    risk: "small",
    reason: "Changes when replay extensions, the editor drag handle, and rare inbox dialogs load, not what they do. Off restores the eager startup loading.",
  },
} as const satisfies FeatureFlagDefinition;
