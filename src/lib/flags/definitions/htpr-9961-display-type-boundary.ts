import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9961_DISPLAY_TYPE_BOUNDARY_FLAG = "htpr-9961-display-type-boundary";

export default {
  key: HTPR_9961_DISPLAY_TYPE_BOUNDARY_FLAG,
  kind: "improvement",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-09",
  description: "Seeds the saved sidebar, table and AI chat preferences on a cold visit only from the visitor's own display cookie, so the server fallback can never overwrite what the browser already saved.",
  releaseRisk: {
    risk: "small",
    reason: "Changes which saved preferences seed the first render on a cold visit. Off seeds them from the server fallback display again, which is the older behaviour.",
  },
} as const satisfies FeatureFlagDefinition;
