import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_7612_COMMENT_SLASH_SIDEBAR_FLAG = "htpr-7612-comment-slash-sidebar";

export default {
  key: HTPR_7612_COMMENT_SLASH_SIDEBAR_FLAG,
  kind: "feature",
  shippedOn: "2026-12-16",
  defaultMode: "OWNER_AND_QA",
  description: "Slash skills picked in a ticket comment send the skill, comment draft and ticket context to the AI chat sidebar. Off keeps the existing comment skill flow.",
  releaseRisk: {
    risk: "small",
    reason: "Changes the client prompt route for comment slash skills behind Owner and QA; no data, billing or access path changes.",
  },
} as const satisfies FeatureFlagDefinition;
