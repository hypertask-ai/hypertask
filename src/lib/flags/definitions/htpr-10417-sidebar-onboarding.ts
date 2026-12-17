import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10417_SIDEBAR_ONBOARDING_FLAG = "htpr-10417-sidebar-onboarding";

export default {
  key: HTPR_10417_SIDEBAR_ONBOARDING_FLAG,
  kind: "feature",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-16",
  description:
    "On a new user's first board, the AI chat opens on the right with a short guide instead of the Connect your agent popup. The guide offers three choices: connect a coding agent, build the board from one sentence, or just look around.",
  releaseRisk: {
    risk: "new",
    reason:
      "Changes first-run onboarding for every new signed-up user. Off keeps the Connect your agent popup and the closed chat exactly as today.",
  },
} as const satisfies FeatureFlagDefinition;
