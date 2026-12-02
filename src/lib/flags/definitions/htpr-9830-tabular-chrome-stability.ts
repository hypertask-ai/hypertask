import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9830_TABULAR_CHROME_STABILITY_FLAG = "htpr-9830-tabular-chrome-stability";

export default {
  key: HTPR_9830_TABULAR_CHROME_STABILITY_FLAG,
  kind: "improvement",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-01",
  description:
    "Live counts and times use same-width digits, and the chat composer, archive tabs, ticket reactions and chat thumbnails keep their size while they load.",
  releaseRisk: {
    risk: "small",
    reason:
      "Only changes digit widths and reserves space the app already fills once loaded. No new component, data or permission; Off restores the current layout at once.",
  },
} as const satisfies FeatureFlagDefinition;
