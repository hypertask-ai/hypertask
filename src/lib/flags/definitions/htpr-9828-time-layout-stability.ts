import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9828_TIME_LAYOUT_STABILITY_FLAG = "htpr-9828-time-layout-stability";

export default {
  key: HTPR_9828_TIME_LAYOUT_STABILITY_FLAG,
  kind: "improvement",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-01",
  description:
    "The Time reports page stops jumping while it loads: the side rail is in place on first paint and the User filter no longer appears and disappears as the filters settle.",
  releaseRisk: {
    risk: "small",
    reason:
      "Only renders the signed-in user one step earlier and keeps the last report on screen while the next one loads. No new data, permission or component; Off restores today's loading exactly.",
  },
} as const satisfies FeatureFlagDefinition;
