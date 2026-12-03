import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9936_CUT_STARTUP_SCRIPTS_FLAG = "htpr-9936-cut-startup-scripts";

export default {
  key: HTPR_9936_CUT_STARTUP_SCRIPTS_FLAG,
  kind: "improvement",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-03",
  description: "Stops downloading session replay extensions, the disabled push banner, the passkey login client, and closed board overlays on every cold page load.",
  releaseRisk: {
    risk: "small",
    reason: "Skips only script downloads for surfaces that are off or closed at first paint; each one loads on demand when it is actually used.",
  },
} as const satisfies FeatureFlagDefinition;
