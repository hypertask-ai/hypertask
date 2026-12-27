import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_11146_HIDE_TRASHED_NESTED_FLAG = "htpr-11146-hide-trashed-nested";

export default {
  key: HTPR_11146_HIDE_TRASHED_NESTED_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-27",
  defaultMode: "EVERYONE",
  description:
    "Hides trashed tickets from pinned comments, starred comments, the comment count and a ticket's related tickets. Off shows them there again until they are permanently deleted.",
  releaseRisk: {
    risk: "small",
    reason: "Adds a filter to four reads. Board access rules stay the same and no data changes.",
  },
} as const satisfies FeatureFlagDefinition;
