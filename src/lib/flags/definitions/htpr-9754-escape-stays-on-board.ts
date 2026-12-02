import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9754_ESCAPE_STAYS_ON_BOARD_FLAG = "htpr-9754-escape-stays-on-board";

export default {
  key: HTPR_9754_ESCAPE_STAYS_ON_BOARD_FLAG,
  kind: "bugfix",
  defaultMode: "EVERYONE",
  shippedOn: "2026-12-02",
  description: "Escape from a ticket stays on the board instead of jumping back to the ticket a moment later.",
  related: ["htpr-9621-auto-switch-account"],
  releaseRisk: {
    risk: "small",
    reason: "The ticket account switch only starts while the browser is still on that ticket's page, so it can switch less often, never more. Off keeps the previous check.",
  },
} as const satisfies FeatureFlagDefinition;
