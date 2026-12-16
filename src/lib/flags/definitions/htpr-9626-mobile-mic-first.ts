import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9626_MOBILE_MIC_FIRST_FLAG = "htpr-9626-mobile-mic-first";

export default {
  key: HTPR_9626_MOBILE_MIC_FIRST_FLAG,
  kind: "improvement",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-16",
  description:
    "On a phone, the New Task composer and New Task title field keep the big filled mic on the right and show Send or Confirm beside it once text is entered. Desktop is unchanged.",
  releaseRisk: {
    risk: "small",
    reason:
      "Only moves and restyles the existing phone dictation mic and reveals the existing Send or title Confirm action beside it. Off restores today's phone controls and desktop is untouched.",
  },
} as const satisfies FeatureFlagDefinition;
