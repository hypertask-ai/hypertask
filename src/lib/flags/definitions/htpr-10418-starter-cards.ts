import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10418_STARTER_CARDS_FLAG = "htpr-10418-starter-cards";

export default {
  key: HTPR_10418_STARTER_CARDS_FLAG,
  kind: "improvement",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-16",
  description:
    "New boards start with two short starter cards instead of one long Connect your AI task: assign a card to your agent, then press C to add a real task.",
  releaseRisk: {
    risk: "small",
    reason:
      "Replaces the single wall-of-text CLI/MCP starter task on newly provisioned boards with two concise starter cards. Off keeps the existing Connect your AI to Hypertask card unchanged.",
  },
} as const satisfies FeatureFlagDefinition;
