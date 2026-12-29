import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_11158_BOARD_MOVE_LABELS_FLAG = "htpr-11158-board-move-labels";

export default {
  key: HTPR_11158_BOARD_MOVE_LABELS_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-27",
  defaultMode: "OWNER_AND_QA",
  description: "On swaps a ticket's labels for the new board's labels in one save when it moves to another board, so a failed save keeps every label. Off removes and adds the labels one by one again.",
  releaseRisk: {
    risk: "new",
    highRisk: "data-deletion",
    reason: "Changes how the label links of a moved ticket are removed and recreated. The labels a successful move ends with stay the same.",
    harmEvidence: {
      harm: "permanent-deletion",
      scenario: "A ticket moves to another board, its old label link is deleted, and the save fails before the new link exists. The ticket has lost that label for good.",
    },
  },
} as const satisfies FeatureFlagDefinition;
