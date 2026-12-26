import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10695_STOP_ACCOUNT_BOOMERANG_FLAG = "htpr-10695-stop-account-boomerang";

export default {
  key: HTPR_10695_STOP_ACCOUNT_BOOMERANG_FLAG,
  kind: "bugfix",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-26",
  description: "On sends other open board and ticket tabs to the Inbox after an account switch and ignores link prefetches, so neither flips the account back. Off reloads those tabs in place and lets a prefetch switch accounts.",
  releaseRisk: {
    risk: "new",
    highRisk: "access",
    reason: "Changes where every other open tab lands after an account switch and when the server may change the active account.",
    harmEvidence: {
      harm: "auth-bypass",
      scenario: "A background tab or link prefetch silently makes another signed-in account active, so the person reads and writes as the wrong account.",
    },
  },
} as const satisfies FeatureFlagDefinition;
