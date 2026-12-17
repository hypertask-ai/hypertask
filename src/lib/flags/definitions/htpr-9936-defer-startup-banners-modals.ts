import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9936_DEFER_STARTUP_BANNERS_MODALS_FLAG = "htpr-9936-defer-startup-banners-modals";

export default {
  key: HTPR_9936_DEFER_STARTUP_BANNERS_MODALS_FLAG,
  kind: "improvement",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-16",
  description: "Stops mounting the disabled notification banner and downloading closed board modals until they are opened.",
  releaseRisk: {
    risk: "small",
    reason: "Only defers scripts for hidden or closed surfaces. Off keeps the banner and modal chunks in the board startup path.",
  },
} as const satisfies FeatureFlagDefinition;
