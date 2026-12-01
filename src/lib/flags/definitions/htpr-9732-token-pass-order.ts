import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9732_TOKEN_PASS_ORDER_FLAG = "htpr-9732-token-pass-order";

export default {
  key: HTPR_9732_TOKEN_PASS_ORDER_FLAG,
  kind: "improvement",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-01",
  description:
    "Hypertask-paid Auto tries direct Anthropic credit, then Token Pass models, then paid Vercel Gateway with an urgent funding alert.",
  releaseRisk: {
    risk: "small",
    highRisk: "money",
    reason: "Changes which Hypertask-funded route pays for Auto inference; customer and agent keys retain their existing routes.",
    harmEvidence: {
      harm: "charge",
      scenario: "If Token Pass is unavailable, Auto can incur paid Vercel Gateway charges after exhausting direct Anthropic credit.",
    },
  },
} as const satisfies FeatureFlagDefinition;
