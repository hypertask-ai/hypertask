import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10374_CANCEL_ALL_PLANS_FLAG = "htpr-10374-cancel-all-plans";

export default {
  key: HTPR_10374_CANCEL_ALL_PLANS_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-16",
  defaultMode: "OWNER_AND_QA",
  description: "Cancels all active, trialing, and past-due paid plans for a team under the team seat billing lock and rejects empty cancellations. Off restores legacy monthly and yearly price-filtered cancellation.",
  releaseRisk: {
    risk: "small",
    highRisk: "money",
    reason: "Changes Stripe subscription cancellation under the team seat billing lock.",
    harmEvidence: {
      harm: "charge",
      scenario: "A broken cancellation path can leave paid plans or trials billing in Stripe or clear the wrong subscription.",
    },
  },
} as const satisfies FeatureFlagDefinition;
