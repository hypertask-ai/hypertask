import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10312_SIGN_OAUTH_SUCCESS_REDIRECT_FLAG = "htpr-10312-sign-oauth-success-redirect";

export default {
  key: HTPR_10312_SIGN_OAUTH_SUCCESS_REDIRECT_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-15",
  defaultMode: "OWNER_AND_QA",
  description: "On signs OAuth success redirect links at /oauth/authorize and requires a valid signature on /oauth/success, blocking unsigned external redirect_uri links. Off restores unsigned redirect_uri validation.",
  releaseRisk: {
    risk: "small",
    highRisk: "access",
    reason: "Only adds an HMAC signature check on /oauth/success redirects issued by /oauth/authorize; registered OAuth clients receive signed links automatically.",
    harmEvidence: {
      harm: "auth-bypass",
      scenario: "Without a server signature check, anyone can craft /oauth/success?redirect_uri=https://evil.example links that redirect users off-site from a trusted Hypertask OAuth screen.",
    },
  },
} as const satisfies FeatureFlagDefinition;
