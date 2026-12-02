import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9829_BOARD_MOBILE_LAYOUT_STABILITY_FLAG = "htpr-9829-board-mobile-layout-stability";

export default {
  key: HTPR_9829_BOARD_MOBILE_LAYOUT_STABILITY_FLAG,
  kind: "improvement",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-01",
  description:
    "Board cards, view tabs, phone floating buttons and phone search suggestions keep their place while the page loads instead of jumping.",
  releaseRisk: {
    risk: "small",
    reason:
      "Only changes loading placeholder heights, keeps the view tabs on one scrollable row and reserves the phone dock space early. No data, permission or new component; Off restores the current layout.",
  },
} as const satisfies FeatureFlagDefinition;
