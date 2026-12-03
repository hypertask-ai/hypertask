import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9762_OWN_KEY_NO_CREDIT_FLAG = "htpr-9762-own-key-no-credit";

export default {
  key: HTPR_9762_OWN_KEY_NO_CREDIT_FLAG,
  kind: "bugfix",
  defaultMode: "EVERYONE",
  shippedOn: "2026-12-02",
  description:
    "When a team's own AI key has no credit left, the agent and CLI task writer answer 402 with a top-up message, and no AI error alert is raised. Off answers 502 with the provider's text and reports errors.",
  releaseRisk: {
    risk: "small",
    reason:
      "Only changes own-key credit failures: the agent and CLI task writer status and message, and the server error reports. Off restores the 502 and the reports.",
  },
} as const satisfies FeatureFlagDefinition;
