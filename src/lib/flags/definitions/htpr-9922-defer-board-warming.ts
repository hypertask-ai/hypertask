import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9922_DEFER_BOARD_WARMING_FLAG = "htpr-9922-defer-board-warming";

export default {
  key: HTPR_9922_DEFER_BOARD_WARMING_FLAG,
  kind: "improvement",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-03",
  description: "Wait for board paint before warming the ticket shell, and prefetch ticket data only on pointer or keyboard intent instead of initial card focus.",
  releaseRisk: {
    risk: "small",
    reason: "Changes client-side preload timing only; existing ticket rendering, API authorization and data writes remain unchanged. Off restores eager editor warming and initial-focus prefetch.",
  },
} as const satisfies FeatureFlagDefinition;
