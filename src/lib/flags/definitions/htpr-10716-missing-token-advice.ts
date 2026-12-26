import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10716_MISSING_TOKEN_ADVICE_FLAG = "htpr-10716-missing-token-advice";

export default {
  key: HTPR_10716_MISSING_TOKEN_ADVICE_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-26",
  defaultMode: "OWNER_AND_QA",
  description: "On tells an API request that has no token how to send one. Off keeps the old advice to replace the agent's token. A request with no token has no user, so it only sees the new advice when this is on for Everyone.",
  releaseRisk: {
    risk: "new",
    highRisk: "access",
    reason: "Only the advice text in the refusal changes. Every request without a token is still refused with status 401. Off restores the old text.",
    harmEvidence: {
      harm: "auth-bypass",
      scenario: "This code builds the refusal for API requests with no token. If it stopped answering 401, a caller with no login could be treated as signed in and reach private board data.",
    },
  },
} as const satisfies FeatureFlagDefinition;
