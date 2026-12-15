import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_8998_JUMP_TO_TOP_FLAG = "htpr-8998-jump-to-top";

export default {
  key: HTPR_8998_JUMP_TO_TOP_FLAG,
  kind: "feature",
  shippedOn: "2026-12-15",
  defaultMode: "OWNER_AND_QA",
  description: "Shows a minimalist jump-to-top button on long tickets and makes the gg shortcut scroll back to the top. Off hides the button and leaves gg on the description.",
  releaseRisk: {
    risk: "small",
    reason: "Adds a client-only scroll control and shortcut on the ticket page behind Owner and QA; no data, billing, or access path changes.",
  },
} as const satisfies FeatureFlagDefinition;
