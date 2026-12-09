import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9869_AUTH_ACCESS_ERROR_HANDLER_FLAG = "htpr-9869-auth-access-error-handler";

export default {
  key: HTPR_9869_AUTH_ACCESS_ERROR_HANDLER_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-09",
  defaultMode: "OWNER_AND_QA",
  description: "On routes agent archive, agent delete, and CLI sign-in error popups through the shared notifyError handler, which keeps the server reason and reports bug-level failures. Off keeps the legacy toast.error messages.",
  releaseRisk: {
    risk: "small",
    highRisk: "access",
    reason: "Routes agent archive, agent delete, and CLI auth error popups through the shared notifyError handler.",
    harmEvidence: {
      harm: "auth-bypass",
      scenario: "A broken error-handling path during CLI sign-in or agent board-access management could leave an auth or deletion flow in an unexpected state.",
    },
  },
} as const satisfies FeatureFlagDefinition;
