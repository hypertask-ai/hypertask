import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10313_DISABLE_VERIFY_CODE_STATS_FLAG = "htpr-10313-disable-verify-code-stats";

export default {
  key: HTPR_10313_DISABLE_VERIFY_CODE_STATS_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-15",
  defaultMode: "OWNER_AND_QA",
  description: "On blocks GET /api/auth/verify-code with 405 Method Not Allowed so live verification code statistics are not exposed. Off restores the legacy stats response.",
  releaseRisk: {
    risk: "small",
    highRisk: "access",
    reason: "Only disables the unused GET stats handler on /api/auth/verify-code; POST code verification and the internal cleanup script are untouched.",
    harmEvidence: {
      harm: "private-data-exposure",
      scenario: "Leaving GET /api/auth/verify-code open exposes live verification code counts and runs five unthrottled database count queries per unauthenticated request.",
    },
  },
} as const satisfies FeatureFlagDefinition;
