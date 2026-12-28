import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_11241_OAUTH_METADATA_CORS_FLAG = "htpr-11241-oauth-metadata-cors";

export default {
  key: HTPR_11241_OAUTH_METADATA_CORS_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-28",
  defaultMode: "EVERYONE",
  description: "On lets browser-based apps read the public OAuth server metadata. Off blocks them again.",
  releaseRisk: {
    risk: "small",
    highRisk: "access",
    reason: "Only adds open CORS headers to a public document that never reads cookies. Token and consent checks are unchanged.",
    harmEvidence: {
      harm: "auth-bypass",
      scenario: "If this route began returning caller-specific data, open CORS headers would let any website read it.",
    },
  },
} as const satisfies FeatureFlagDefinition;
