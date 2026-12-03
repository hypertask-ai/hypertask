import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9897_PRUNE_SMOKE_FIXTURE_FLAG = "htpr-9897-prune-smoke-fixture";

export default {
  key: HTPR_9897_PRUNE_SMOKE_FIXTURE_FLAG,
  kind: "bugfix",
  defaultMode: "EVERYONE",
  shippedOn: "2026-12-03",
  description: "Remove accumulated test notifications and assignment activity from the dedicated production smoke fixture before and after each check, reducing database reads and writes.",
  releaseRisk: {
    risk: "small",
    reason: "Permanently deletes only matching smoke-fixture activity and notifications in bounded batches. Active human inbox notifications and authored comments stay untouched. Off keeps the previous behavior.",
  },
} as const satisfies FeatureFlagDefinition;
