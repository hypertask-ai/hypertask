import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10873_RATE_LIMIT_HEADERS_FLAG = "htpr-10873-rate-limit-headers";

export default {
  key: HTPR_10873_RATE_LIMIT_HEADERS_FLAG,
  kind: "improvement",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-26",
  description: "Agent API replies say how many calls are allowed per minute, how many are left and when the count resets, so agents slow down before they are refused. Off restores replies without these headers.",
  releaseRisk: {
    risk: "new",
    highRisk: "access",
    reason: "The same calls are counted and refused at the same limits. Only reply headers and the wording of a refused reply change. Off restores the old replies.",
    harmEvidence: {
      harm: "private-data-exposure",
      scenario: "If building the new reply failed inside the limiter, the limiter would let the call through, so a stolen token could read private board data without a per-minute ceiling.",
    },
  },
} as const satisfies FeatureFlagDefinition;
