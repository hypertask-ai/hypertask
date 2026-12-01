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
    highRisk: "access",
    reason: "Reuses verified device sessions, the shared probe limit and the board loader's access check; only Owner and QA receive automatic switching.",
    harmEvidence: {
      harm: "private-data-exposure",
      scenario: "A signed-in account without board access could see private board data if another account on the same device were treated as proof of access.",
    },
  },
} as const satisfies FeatureFlagDefinition;
