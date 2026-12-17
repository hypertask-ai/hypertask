import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10382_CYCLE_DELETE_GUARD_FLAG = "htpr-10382-cycle-delete-guard";

export default {
  key: HTPR_10382_CYCLE_DELETE_GUARD_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-16",
  defaultMode: "OWNER_AND_QA",
  description: "Blocks parent-task cycles and repeated recursion during cross-board moves and task deletion; Off restores legacy traversal.",
  releaseRisk: {
    risk: "small",
    highRisk: "data-deletion",
    reason: "Prevents cyclic parent links and repeated deletion of the same task tree.",
    harmEvidence: {
      harm: "permanent-deletion",
      scenario: "Without the guard a cyclic parent graph or repeated task delete can permanently delete the same task tree more than intended.",
    },
  },
} as const satisfies FeatureFlagDefinition;
