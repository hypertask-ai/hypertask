import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10125_ATOMIC_BOARD_JOIN_FLAG = "htpr-10125-atomic-board-join";

export default {
  key: HTPR_10125_ATOMIC_BOARD_JOIN_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-05",
  defaultMode: "OWNER_AND_QA",
  description: "Claims finite board invite uses, team seats, and board membership inside one locked transaction, and allows Free teams without a saved customer id to add members. Off restores legacy split-lock redemption.",
  releaseRisk: {
    risk: "small",
    highRisk: "money",
    reason: "Changes team seat allocation and board invite redemption under the team seat lock.",
    harmEvidence: {
      harm: "charge",
      scenario: "A concurrent or failed invite join can allocate and charge an extra team seat without completing board membership.",
    },
  },
} as const satisfies FeatureFlagDefinition;
