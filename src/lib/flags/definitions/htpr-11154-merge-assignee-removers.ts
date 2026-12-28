import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_11154_MERGE_ASSIGNEE_REMOVERS_FLAG = "htpr-11154-merge-assignee-removers";

export default {
  key: HTPR_11154_MERGE_ASSIGNEE_REMOVERS_FLAG,
  kind: "improvement",
  shippedOn: "2026-12-27",
  defaultMode: "OWNER_AND_QA",
  description: "On removes a single person or agent from a ticket through the shared assignee remover. Off uses the earlier separate remover. Both give the same result.",
  releaseRisk: {
    risk: "new",
    highRisk: "data-deletion",
    reason: "Routes single-row unassigns through the remover that also deletes several assignee rows at once.",
    harmEvidence: {
      harm: "permanent-deletion",
      scenario: "A wrong row filter in the shared remover permanently deletes other people's or agents' assignments when someone takes one assignee off a ticket.",
    },
  },
} as const satisfies FeatureFlagDefinition;
