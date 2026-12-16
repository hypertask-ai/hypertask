import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10397_SECONDARY_STATE_MACHINES_FLAG = "htpr-10397-secondary-state-machines";

export default {
  key: HTPR_10397_SECONDARY_STATE_MACHINES_FLAG,
  kind: "bugfix",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-16",
  description: "Returns a device sign-in to waiting when approval fails after the claim, and expires the oldest board access requests first.",
  releaseRisk: {
    risk: "small",
    reason: "Only changes cleanup order and a failed sign-in's leftover state. Off restores the stuck claim and the creation-order sweep.",
  },
} as const satisfies FeatureFlagDefinition;
