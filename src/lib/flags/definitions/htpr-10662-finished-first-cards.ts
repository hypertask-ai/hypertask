import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10662_FINISHED_FIRST_CARDS_FLAG = "htpr-10662-finished-first-cards";

export default {
  key: HTPR_10662_FINISHED_FIRST_CARDS_FLAG,
  kind: "bugfix",
  defaultMode: "EVERYONE",
  shippedOn: "2026-12-25",
  description:
    "Draws the visible cards of a large board in their finished design from the first paint, so they no longer change shape and move while the board loads.",
  releaseRisk: {
    risk: "small",
    reason: "Only changes which card design is drawn before a large board is ready; no data is read or written. Off restores the lighter first cards.",
  },
} as const satisfies FeatureFlagDefinition;
