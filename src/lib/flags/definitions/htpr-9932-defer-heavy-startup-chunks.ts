import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9932_DEFER_HEAVY_STARTUP_CHUNKS_FLAG =
  "htpr-9932-defer-heavy-startup-chunks";

export default {
  key: HTPR_9932_DEFER_HEAVY_STARTUP_CHUNKS_FLAG,
  kind: "improvement",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-03",
  description:
    "Loads the editor drag handle and the rare inbox modals only when they are opened instead of with the first screen.",
  releaseRisk: {
    risk: "small",
    reason:
      "Only changes when three existing client chunks download. No new UI, data writes or permissions; Off keeps today's loading order.",
  },
} as const satisfies FeatureFlagDefinition;
