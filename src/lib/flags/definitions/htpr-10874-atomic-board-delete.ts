import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10874_ATOMIC_BOARD_DELETE_FLAG = "htpr-10874-atomic-board-delete";

export default {
  key: HTPR_10874_ATOMIC_BOARD_DELETE_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-26",
  defaultMode: "OWNER_AND_QA",
  description: "On deletes a board and everything on it in one transaction, allows deleting archived boards, and answers 403 to people who are not board admins. Off keeps the step-by-step delete, refuses archived boards, and answers 401.",
  releaseRisk: {
    risk: "new",
    highRisk: "data-deletion",
    reason: "Changes board deletion to run in one database transaction and lets board admins delete archived boards.",
    harmEvidence: {
      harm: "permanent-deletion",
      scenario: "A failed step halfway through a board delete leaves the board gone while its tickets, notifications or members remain, and members lose a board that was never fully deleted.",
    },
  },
} as const satisfies FeatureFlagDefinition;
