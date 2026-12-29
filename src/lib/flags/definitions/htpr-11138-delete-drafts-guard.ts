import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_11138_DELETE_DRAFTS_GUARD_FLAG = "htpr-11138-delete-drafts-guard";

export default {
  key: HTPR_11138_DELETE_DRAFTS_GUARD_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-27",
  defaultMode: "EVERYONE",
  description: "Discarding a draft needs a valid ticket and draft type. Off restores accepting any request body.",
  releaseRisk: {
    risk: "small",
    highRisk: "data-deletion",
    reason: "Only refuses malformed discard requests; valid ones delete the same single draft as before.",
    harmEvidence: {
      harm: "permanent-deletion",
      scenario: "A discard request without a ticket id permanently deletes every saved draft of that type for the person.",
    },
  },
} as const satisfies FeatureFlagDefinition;
