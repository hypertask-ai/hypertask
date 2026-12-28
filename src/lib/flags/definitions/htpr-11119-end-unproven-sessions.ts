import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_11119_END_UNPROVEN_SESSIONS_FLAG = "htpr-11119-end-unproven-sessions";

export default {
  key: HTPR_11119_END_UNPROVEN_SESSIONS_FLAG,
  kind: "bugfix",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-27",
  description: "On ends every earlier sign-in, old and new style, when someone proves they own an email address, and refuses to convert sign-ins of accounts that have not confirmed their address yet. Off ends only the old-style sign-ins.",
  releaseRisk: {
    risk: "new",
    highRisk: "access",
    reason: "Changes which signed-in sessions survive an email confirmation and blocks session conversion for unconfirmed board-first signups.",
    harmEvidence: {
      harm: "auth-bypass",
      scenario: "Someone signs up with another person's email address, keeps the Better Auth session from before the confirmation, and stays inside the account after its real owner confirms the address.",
    },
  },
} as const satisfies FeatureFlagDefinition;
