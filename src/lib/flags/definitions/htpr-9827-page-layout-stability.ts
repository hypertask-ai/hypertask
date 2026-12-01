import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9827_PAGE_LAYOUT_STABILITY_FLAG = "htpr-9827-page-layout-stability";

export default {
  key: HTPR_9827_PAGE_LAYOUT_STABILITY_FLAG,
  kind: "improvement",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-01",
  description:
    "Stops layout jumps on slow networks: Verify email, Agents, Pages, report timestamps and the login box hold their place while data loads.",
  releaseRisk: {
    risk: "small",
    reason: "Only reserves space and changes when loading placeholders show; no data or permission changes.",
  },
} as const satisfies FeatureFlagDefinition;
