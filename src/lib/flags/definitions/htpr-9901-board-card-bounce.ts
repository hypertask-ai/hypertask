import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9901_BOARD_CARD_BOUNCE_FLAG = "htpr-9901-board-card-bounce";

export default {
  key: HTPR_9901_BOARD_CARD_BOUNCE_FLAG,
  kind: "bugfix",
  defaultMode: "EVERYONE",
  shippedOn: "2026-12-03",
  description:
    "Board cards go straight from their loading shape to the real card, and wait for the card details and subtask setting, so cards below no longer bounce down and back up while the board loads.",
  releaseRisk: {
    risk: "small",
    reason:
      "Only changes which component draws a loading card and holds a column's cards for the moment its card details are unknown. No data writes, permissions or new component; Off restores the current loading path.",
  },
} as const satisfies FeatureFlagDefinition;
