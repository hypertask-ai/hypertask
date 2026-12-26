import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10897_BOARD_DELETE_404_FLAG = "htpr-10897-board-delete-404";

export default {
  key: HTPR_10897_BOARD_DELETE_404_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-26",
  defaultMode: "OWNER_AND_QA",
  description: "On answers 404 Board not found when deleting a missing or already deleted board. Off keeps the earlier 400 Missing Required Data answer.",
  releaseRisk: {
    risk: "new",
    highRisk: "data-deletion",
    reason: "Changes the error status returned by board deletion when the target board does not exist or is already deleted.",
    harmEvidence: {
      harm: "permanent-deletion",
      scenario: "A broken check in board deletion could refuse valid deletes or fail to stop deletion of an already deleted board.",
    },
  },
} as const satisfies FeatureFlagDefinition;
