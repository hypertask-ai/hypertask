import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9070_STILL_FOCUS_BAR_FLAG = "htpr-9070-still-focus-bar";

export default {
  key: HTPR_9070_STILL_FOCUS_BAR_FLAG,
  kind: "bugfix",
  defaultMode: "EVERYONE",
  shippedOn: "2026-12-02",
  description: "Board cards keep their text still when keyboard focus moves: the focus and blocked bars draw on top of the card edge instead of pushing the content right.",
  releaseRisk: {
    risk: "small",
    reason: "Changes only how the board card's left bar is painted. Off restores the bar that shifts card text by 4px.",
  },
} as const satisfies FeatureFlagDefinition;
