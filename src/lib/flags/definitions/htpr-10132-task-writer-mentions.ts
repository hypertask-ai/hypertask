import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10132_TASK_WRITER_MENTIONS_FLAG = "htpr-10132-task-writer-mentions";

export default {
  key: HTPR_10132_TASK_WRITER_MENTIONS_FLAG,
  kind: "feature",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-07",
  description:
    "Typing @ in the Ctrl+J task writer opens a picker for board people and agents, and a picked mention reaches the created task as a clickable Hypertask mention.",
  releaseRisk: {
    risk: "small",
    reason:
      "Adds an @ mention picker in the Ctrl+J task writer reusing MentionListRows and preserves picked mentions into clickable description spans. Off keeps current Ctrl+J behavior.",
  },
} as const satisfies FeatureFlagDefinition;
