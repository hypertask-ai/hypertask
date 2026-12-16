import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10399_BOARD_VIEWS_WRAP_TOGGLE_FLAG = "htpr-10399-board-views-wrap-toggle";

export default {
  key: HTPR_10399_BOARD_VIEWS_WRAP_TOGGLE_FLAG,
  kind: "improvement",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-16",
  description: "Wraps desktop board view tabs onto new lines by default and adds an Overflow hidden toggle in Manage views.",
  releaseRisk: {
    risk: "small",
    reason: "Only changes desktop board view tab wrapping and adds one local preference toggle in Manage views; Off keeps the current single-row scrolling bar.",
  },
} as const satisfies FeatureFlagDefinition;
