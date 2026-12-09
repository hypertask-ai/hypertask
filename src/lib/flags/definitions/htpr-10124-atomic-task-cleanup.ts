import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10124_ATOMIC_TASK_CLEANUP_FLAG = "htpr-10124-atomic-task-cleanup";

export default {
  key: HTPR_10124_ATOMIC_TASK_CLEANUP_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-05",
  defaultMode: "OWNER_AND_QA",
  description: "Runs permanent task tree cleanup inside one transaction so a mid-cleanup failure rolls back cleanly. Off restores the legacy non-transactional cleanup path.",
  releaseRisk: {
    risk: "small",
    highRisk: "data-deletion",
    reason: "Changes permanent task tree cleanup to run atomically inside one database transaction.",
    harmEvidence: {
      harm: "permanent-deletion",
      scenario: "A failed mid-cleanup step leaves a trashed ticket stripped of comments, attachments, and details if restored.",
    },
  },
} as const satisfies FeatureFlagDefinition;
