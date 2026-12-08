import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9926_PLAN_STATE_GUARDS_FLAG = "htpr-9926-plan-state-guards";

export default {
  key: HTPR_9926_PLAN_STATE_GUARDS_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-05",
  defaultMode: "OWNER_AND_QA",
  description: "Keeps replaced plans expired during plan upgrades and runs plan expiration under the team seat lock. Off restores legacy webhook activation and unlocked expiration.",
  releaseRisk: {
    risk: "small",
    highRisk: "money",
    reason: "Changes plan upgrade webhook activation and team plan expiration paths.",
    harmEvidence: {
      harm: "charge",
      scenario: "A plan upgrade webhook or status check can leave two active plans or prematurely expire a paying team.",
    },
  },
} as const satisfies FeatureFlagDefinition;
