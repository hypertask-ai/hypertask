import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9937_BATCH_REALTIME_ZERO_DUPS_FLAG = "htpr-9937-batch-realtime-zero-dups";

export default {
  key: HTPR_9937_BATCH_REALTIME_ZERO_DUPS_FLAG,
  kind: "improvement",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-03",
  description: "Signs in to realtime channels in one batched request and stops the remaining duplicate startup requests on boards, inbox, My Tasks, and tickets.",
  releaseRisk: {
    risk: "small",
    reason: "Reuses the same channel authorization rules and only removes repeat requests; Off restores one realtime auth request per channel and the earlier startup refetches.",
  },
} as const satisfies FeatureFlagDefinition;
