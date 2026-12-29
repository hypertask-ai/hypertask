import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_11122_PAST_DUE_PLAN_CONTINUITY_FLAG = "htpr-11122-past-due-plan-continuity";

export default {
  key: HTPR_11122_PAST_DUE_PLAN_CONTINUITY_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-27",
  defaultMode: "OWNER_AND_QA",
  description: "Treats a past-due plan as still held while Stripe retries the card: status checks keep the plan and seat billing keeps its quantity in step. Off expires the plan on a status check and skips its seat billing.",
  releaseRisk: {
    risk: "small",
    highRisk: "money",
    reason: "Past-due teams keep their plan on status checks and start receiving seat quantity updates in Stripe.",
    harmEvidence: {
      harm: "charge",
      scenario: "A past-due team that adds a member is invoiced for the extra seat while its last payment is still failing.",
    },
  },
} as const satisfies FeatureFlagDefinition;
