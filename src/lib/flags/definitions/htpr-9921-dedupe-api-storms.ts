import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9921_DEDUPE_API_STORMS_FLAG = "htpr-9921-dedupe-api-storms";

export default {
  key: HTPR_9921_DEDUPE_API_STORMS_FLAG,
  kind: "bugfix",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-03",
  description: "Reuse board and ticket reads and create tokens and public share links only when needed.",
  releaseRisk: {
    risk: "small",
    reason: "Shares existing reads without changing permissions or clipboard output. Off restores eager requests and short-lived reads.",
  },
} as const satisfies FeatureFlagDefinition;
