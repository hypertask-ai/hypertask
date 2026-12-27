import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_11126_OAUTH_INPUT_CORS_FLAG = "htpr-11126-oauth-input-cors";

export default {
  key: HTPR_11126_OAUTH_INPUT_CORS_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-27",
  defaultMode: "EVERYONE",
  description: "On answers unreadable OAuth requests with a clear 400 and lets browser-based apps call /oauth/token and /oauth/register. Off restores the 500 errors and blocks those apps.",
  releaseRisk: {
    risk: "small",
    highRisk: "access",
    reason: "Only rejects input that already failed and adds open CORS headers to two endpoints that never read cookies. Code, PKCE, client and redirect checks are unchanged.",
    harmEvidence: {
      harm: "auth-bypass",
      scenario: "If the new input check returned early with a success or skipped the PKCE, client or redirect checks, a caller could get an access token without a valid authorization code.",
    },
  },
} as const satisfies FeatureFlagDefinition;
