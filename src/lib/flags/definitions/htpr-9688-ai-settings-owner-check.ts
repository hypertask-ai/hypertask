import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9688_AI_SETTINGS_OWNER_CHECK_FLAG = "htpr-9688-ai-settings-owner-check";

export default {
  key: HTPR_9688_AI_SETTINGS_OWNER_CHECK_FLAG,
  shippedOn: "2026-12-02",
  kind: "bugfix",
  defaultMode: "EVERYONE",
  description: "Settings, AI models, API keys and AI features unlock their switches from the server's team owner check and name the team owner when you are not them.",
  releaseRisk: {
    risk: "small",
    reason: "Only changes which existing switches the page enables; every save still passes the unchanged server team owner gate.",
  },
} as const satisfies FeatureFlagDefinition;
