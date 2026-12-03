import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9889_BOARD_CARD_STABILITY_FLAG = "htpr-9889-board-card-stability";

export default {
  key: HTPR_9889_BOARD_CARD_STABILITY_FLAG,
  kind: "bugfix",
  defaultMode: "EVERYONE",
  shippedOn: "2026-12-03",
  description:
    "Board cards and the board controls row keep their place while the board loads instead of jumping when the real cards and card details arrive.",
  releaseRisk: {
    risk: "small",
    reason:
      "Only changes loading placeholder heights and seeds the saved card details into the server board page. No data writes, permissions or new component; Off restores the current loading layout.",
  },
} as const satisfies FeatureFlagDefinition;
