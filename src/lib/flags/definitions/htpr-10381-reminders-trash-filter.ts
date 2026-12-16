import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10381_REMINDERS_TRASH_FILTER_FLAG = "htpr-10381-reminders-trash-filter";

export default {
  key: HTPR_10381_REMINDERS_TRASH_FILTER_FLAG,
  kind: "bugfix",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-16",
  description: "Filters trashed tasks out of reminder list queries so deleted tasks stop appearing in reminders. Off restores the unfiltered reminder list.",
  releaseRisk: {
    risk: "small",
    highRisk: "access",
    reason: "Filters trashed tasks out of reminder list queries.",
    harmEvidence: { harm: "private-data-exposure", scenario: "An incorrect task filter could expose trashed tasks or hide valid reminders." },
  },
} as const satisfies FeatureFlagDefinition;
