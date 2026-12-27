import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_11112_COMMENT_DELETE_OWNERSHIP_FLAG = "htpr-11112-comment-delete-ownership";

export default {
  key: HTPR_11112_COMMENT_DELETE_OWNERSHIP_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-27",
  defaultMode: "EVERYONE",
  description: "On lets people delete only their own comments and HyperAI comments, and answers 403 otherwise. Off lets any board member delete any comment in the web app again; MCP and AI chat keep refusing.",
  releaseRisk: {
    risk: "small",
    highRisk: "access",
    reason: "Moves the comment ownership check into the shared delete service so the web route can no longer skip it.",
    harmEvidence: {
      harm: "auth-bypass",
      scenario: "A board member posts another member's comment id to the delete route and permanently removes that comment and its attachments.",
    },
  },
} as const satisfies FeatureFlagDefinition;
