import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10923_THUMB_BUTTONS_FLAG = "htpr-10923-thumb-buttons";

export default {
  key: HTPR_10923_THUMB_BUTTONS_FLAG,
  kind: "improvement",
  shippedOn: "2026-12-26",
  defaultMode: "OWNER_AND_QA",
  description: "On puts Ask AI and New task as small icons beside the comment box of a phone ticket. Off keeps them as two floating buttons.",
  releaseRisk: {
    risk: "new",
    reason: "Moves two buttons on one phone page; both do the same as before.",
  },
} as const satisfies FeatureFlagDefinition;
