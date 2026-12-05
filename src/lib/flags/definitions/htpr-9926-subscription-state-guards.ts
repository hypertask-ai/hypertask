import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9926_SUBSCRIPTION_STATE_GUARDS_FLAG = "htpr-9926-subscription-state-guards";

export default {
  key: HTPR_9926_SUBSCRIPTION_STATE_GUARDS_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-05",
  defaultMode: "OWNER_AND_QA",
  description: "Keeps superseded subscriptions expired during plan upgrades and runs subscription expiration under the team billing lock. Off restores legacy webhook activation and unlocked expiration.",
  releaseRisk: {
    risk: "small",
    highRisk: "money",
    reason: "Changes Stripe subscription webhook activation and team subscription expiration paths.",
    harmEvidence: {
      harm: "charge",
      scenario: "A plan upgrade webhook or status check can leave two active subscriptions or prematurely expire a paying team.",
    },
  },
} as const satisfies FeatureFlagDefinition;
