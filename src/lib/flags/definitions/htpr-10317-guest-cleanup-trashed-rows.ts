import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10317_GUEST_CLEANUP_TRASHED_ROWS_FLAG = "htpr-10317-guest-cleanup-trashed-rows";

export default {
  key: HTPR_10317_GUEST_CLEANUP_TRASHED_ROWS_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-15",
  defaultMode: "OWNER_AND_QA",
  description: "On includes trashed guest projects and tasks when collecting task children before cascade deletion so saved drafts are deleted before tasks; Off keeps the legacy non-trashed cleanup reads.",
  releaseRisk: {
    risk: "small",
    highRisk: "data-deletion",
    reason: "Includes trashed guest projects and tasks in guest cascade cleanup so saved drafts are deleted before tasks.",
    harmEvidence: {
      harm: "permanent-deletion",
      scenario: "Expanded guest cleanup permanently deletes trashed guest projects, tasks, drafts, and pages when stale guest accounts expire.",
    },
  },
} as const satisfies FeatureFlagDefinition;
