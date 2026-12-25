import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10662_FIRST_PAINT_LABELS_FLAG = "htpr-10662-first-paint-labels";

export default {
  key: HTPR_10662_FIRST_PAINT_LABELS_FLAG,
  kind: "bugfix",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-26",
  description:
    "Lets the first board paint wait a little longer for your saved card labels, so labels no longer arrive late and push cards down.",
  releaseRisk: {
    risk: "small",
    reason: "Raises one server read limit from 300ms to at most 600ms inside the unchanged 800ms board limit; no data is written. Off restores 300ms.",
  },
} as const satisfies FeatureFlagDefinition;
