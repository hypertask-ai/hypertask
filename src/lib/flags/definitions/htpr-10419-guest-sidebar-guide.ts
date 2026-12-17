import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10419_GUEST_SIDEBAR_GUIDE_FLAG = "htpr-10419-guest-sidebar-guide";

export default {
  key: HTPR_10419_GUEST_SIDEBAR_GUIDE_FLAG,
  kind: "feature",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-17",
  description:
    "On the guest demo board, the AI chat shows the same three-choice guide as signed-in onboarding: build a board, see how coding agents connect, or explore. Once the board has the visitor's own cards, a calm Save board free prompt appears in the sidebar.",
  releaseRisk: {
    risk: "new",
    reason: "Shows the Variant A HyperAI onboarding guide and calm save-board prompt in the guest demo sidebar.",
  },
} as const satisfies FeatureFlagDefinition;
