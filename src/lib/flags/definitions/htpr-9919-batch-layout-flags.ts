import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9919_BATCH_LAYOUT_FLAGS_FLAG = "htpr-9919-batch-layout-flags";

export default {
  key: HTPR_9919_BATCH_LAYOUT_FLAGS_FLAG,
  kind: "improvement",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-03",
  description: "Loads the page's layout switches in one batch and reuses the ticket shell already read, so pages start sooner.",
  releaseRisk: {
    risk: "small",
    reason: "Same switch answers from one lookup instead of many; switched off, the layout reads each switch one by one as before.",
  },
} as const satisfies FeatureFlagDefinition;
