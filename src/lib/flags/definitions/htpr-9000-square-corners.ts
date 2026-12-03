import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9000_SQUARE_CORNERS_FLAG = "htpr-9000-square-corners";

export default {
  key: HTPR_9000_SQUARE_CORNERS_FLAG,
  kind: "bugfix",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-02",
  description: "Round buttons, chips, count badges, toggles and remove buttons use 4px corners. The Rounded theme keeps its round shapes.",
  related: ["htpr-7328-rounded-theme"],
  releaseRisk: {
    risk: "small",
    reason: "Corners only. Off removes one class from the page root and every control returns to its previous round shape.",
  },
} as const satisfies FeatureFlagDefinition;
