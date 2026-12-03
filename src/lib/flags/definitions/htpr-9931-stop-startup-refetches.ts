import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9931_STOP_STARTUP_REFETCHES_FLAG = "htpr-9931-stop-startup-refetches";

export default {
  key: HTPR_9931_STOP_STARTUP_REFETCHES_FLAG,
  kind: "improvement",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-03",
  description: "Loads the board, My Tasks, and feature flags once on a cold visit instead of repeating the same requests when realtime connects.",
  releaseRisk: {
    risk: "small",
    reason: "Skips only the duplicate startup refetches; reconnects, realtime events, and every later refresh stay. Off restores the duplicate requests.",
  },
} as const satisfies FeatureFlagDefinition;
