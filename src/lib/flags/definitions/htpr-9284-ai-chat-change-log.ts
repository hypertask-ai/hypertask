import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9284_AI_CHAT_CHANGE_LOG_FLAG = "htpr-9284-ai-chat-change-log";

export default {
  key: HTPR_9284_AI_CHAT_CHANGE_LOG_FLAG,
  kind: "feature",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-16",
  description:
    "Team owners see a read-only log of AI chat team setting changes in Team settings, showing who changed what, from and to, and when. Off hides the log.",
  releaseRisk: {
    risk: "small",
    reason:
      "Shows a read-only audit log only to the team owner, on the team they own. The endpoint refuses non-owners and filters every log entry to the requested team. Off hides the log.",
  },
} as const satisfies FeatureFlagDefinition;
