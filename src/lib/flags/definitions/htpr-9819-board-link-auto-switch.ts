import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9819_BOARD_LINK_AUTO_SWITCH_FLAG = "htpr-9819-board-link-auto-switch";

export default {
  key: HTPR_9819_BOARD_LINK_AUTO_SWITCH_FLAG,
  kind: "feature",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-01",
  description: "Open an unavailable board with the other signed-in account that can access it, keeping the full board link.",
  releaseRisk: {
    risk: "small",
    reason: "Reuses verified device sessions, the shared probe limit and the board loader's access check; only Owner and QA receive automatic switching.",
  },
} as const satisfies FeatureFlagDefinition;
