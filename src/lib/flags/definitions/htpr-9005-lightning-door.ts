import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9005_LIGHTNING_DOOR_FLAG = "htpr-9005-lightning-door";

export default {
  key: HTPR_9005_LIGHTNING_DOOR_FLAG,
  kind: "improvement",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-16",
  description: "Uses one lightning button to open Ctrl+K on every command menu door; Off keeps the current logo, three dots, command sign and text buttons.",
  releaseRisk: {
    risk: "small",
    reason: "Changes command menu door icons, tooltips and corners only; Off restores the current doors.",
  },
} as const satisfies FeatureFlagDefinition;
