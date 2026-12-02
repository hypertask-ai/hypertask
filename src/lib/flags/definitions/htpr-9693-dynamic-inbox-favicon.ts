import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9693_DYNAMIC_INBOX_FAVICON_FLAG = "htpr-9693-dynamic-inbox-favicon";

export default {
  key: HTPR_9693_DYNAMIC_INBOX_FAVICON_FLAG,
  kind: "improvement",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-01",
  description:
    "The browser tab icon shows the inbox count from the sidebar badge, updates live, caps at 99+, and returns to the normal icon at zero.",
  releaseRisk: {
    risk: "small",
    reason:
      "Only redraws the browser tab icon from the inbox count the app already loads and keeps live. No new component, data or permission; Off restores the normal icon at once.",
  },
} as const satisfies FeatureFlagDefinition;
