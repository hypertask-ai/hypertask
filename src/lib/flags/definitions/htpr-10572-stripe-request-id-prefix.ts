import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10572_STRIPE_REQUEST_ID_PREFIX_FLAG =
  "htpr-10572-stripe-request-id-prefix";

export default {
  key: HTPR_10572_STRIPE_REQUEST_ID_PREFIX_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-18",
  defaultMode: "OWNER_AND_QA",
  description:
    "On recognizes Stripe SDK [req_...] prefixed missing subscription item errors so seat billing repairs stale item pointers or skips orphaned subscriptions; Off keeps legacy unprefixed matching.",
  releaseRisk: {
    risk: "small",
    highRisk: "money",
    reason:
      "Restores missing subscription item detection in Stripe seat billing reconciliation after Stripe SDK error messages gained [req_...] prefixes.",
    harmEvidence: {
      harm: "charge",
      scenario:
        "Misclassifying a Stripe error during seat billing reconciliation could either repair a subscription item pointer or skip updating seat quantities.",
    },
  },
} as const satisfies FeatureFlagDefinition;
