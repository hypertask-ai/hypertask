import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10923_THUMB_BUTTONS_FLAG = "htpr-10923-thumb-buttons";

export default {
  key: HTPR_10923_THUMB_BUTTONS_FLAG,
  kind: "improvement",
  shippedOn: "2026-12-26",
  defaultMode: "OWNER_AND_QA",
  description: "On puts all phone ticket buttons in one icon row below the comment box and the title beside Back, with bigger text and a pen instead of the word ai. Off keeps them in the top bar and as two floating buttons.",
  releaseRisk: {
    risk: "new",
    reason: "Moves the buttons and the title on one phone page; each button does the same as before.",
  },
} as const satisfies FeatureFlagDefinition;
