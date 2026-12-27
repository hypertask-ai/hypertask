import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_11108_USER_RATE_LIMIT_FALLBACK_FLAG = "htpr-11108-user-rate-limit-fallback";

export default {
  key: HTPR_11108_USER_RATE_LIMIT_FALLBACK_FLAG,
  kind: "improvement",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-27",
  description: "Person API calls fall back to per-server rate counting when Redis is unreachable instead of failing open. Off restores failing open on Redis outages.",
  releaseRisk: {
    risk: "small",
    highRisk: "access",
    reason: "Only changes person-token rate counting when Redis is unavailable, falling back to the same bounded local counter used for agent tokens. Off restores the prior fail-open path.",
    harmEvidence: {
      harm: "private-data-exposure",
      scenario: "Without a local fallback during a Redis outage, a stolen person token could read private board data with no per-minute rate limit.",
    },
  },
} as const satisfies FeatureFlagDefinition;
