import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_11130_AUTH_LIMITS_FLAG = "htpr-11130-auth-limits";

export default {
  key: HTPR_11130_AUTH_LIMITS_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-27",
  defaultMode: "EVERYONE",
  description:
    "On refuses every sign-in code after five tries for one email in 30 minutes, limits how often the desktop link email can be requested, and reports a sign-out as incomplete when the session could not be revoked. Off restores the earlier behavior.",
  releaseRisk: {
    risk: "small",
    highRisk: "access",
    reason: "Tightens three existing login endpoints; the sign-in link in the same email keeps working when the code limit is reached.",
    harmEvidence: {
      harm: "auth-bypass",
      scenario: "An attacker rotating IP addresses can keep guessing one account's six-digit sign-in code past the five-try limit and sign in when a guess is right.",
    },
  },
} as const satisfies FeatureFlagDefinition;
