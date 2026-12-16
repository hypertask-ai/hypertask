import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10418_STARTER_CARDS_FLAG = "htpr-10418-starter-cards";

export default {
  key: HTPR_10418_STARTER_CARDS_FLAG,
  kind: "improvement",
  defaultMode: "EVERYONE",
  shippedOn: "2026-12-16",
  description:
    "New boards start with one concise starter card instead of one long Connect your AI task: assign the card to your agent to watch it pick up a task, then press C to add a real task.",
  releaseRisk: {
    risk: "small",
    reason:
      "Replaces the single wall-of-text CLI/MCP starter task on newly provisioned boards with one concise starter card. Off keeps the existing Connect your AI to Hypertask card unchanged.",
  },
} as const satisfies FeatureFlagDefinition;
