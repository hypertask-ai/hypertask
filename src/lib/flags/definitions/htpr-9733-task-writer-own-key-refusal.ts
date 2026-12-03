import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9733_TASK_WRITER_OWN_KEY_REFUSAL_FLAG = "htpr-9733-task-writer-own-key-refusal";

export default {
  key: HTPR_9733_TASK_WRITER_OWN_KEY_REFUSAL_FLAG,
  kind: "bugfix",
  defaultMode: "EVERYONE",
  shippedOn: "2026-12-02",
  description:
    "The task writer tells a team whose own AI key ran out of credit or was rejected to top it up or change it in Settings, instead of failing with a server error that pages engineering.",
  releaseRisk: {
    risk: "small",
    reason:
      "Changes only the message, status and error report for task-writer failures on a team's own AI key. Platform-funded keys, routing and every other failure are unchanged; Off restores the previous 500 and report.",
  },
} as const satisfies FeatureFlagDefinition;
