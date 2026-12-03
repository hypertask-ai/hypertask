import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9938_COLD_SSR_PARALLEL_DB_FLAG = "htpr-9938-cold-ssr-parallel-db";

export default {
  key: HTPR_9938_COLD_SSR_PARALLEL_DB_FLAG,
  kind: "improvement",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-03",
  description: "Server renders cold board and inbox visits before the browser stores display preferences, and overlaps the independent board and inbox database reads.",
  releaseRisk: {
    risk: "small",
    reason: "Cold visits render the same board and inbox from the server with first-visit display defaults, and a cold inbox groups dates in UTC until the browser stores its time zone. Off keeps today's client waterfall and sequential reads.",
  },
} as const satisfies FeatureFlagDefinition;
