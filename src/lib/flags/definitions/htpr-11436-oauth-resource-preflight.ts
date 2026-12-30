import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_11436_OAUTH_RESOURCE_PREFLIGHT_FLAG = "htpr-11436-oauth-resource-preflight";

export default {
  key: HTPR_11436_OAUTH_RESOURCE_PREFLIGHT_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-30",
  defaultMode: "EVERYONE",
  description: "On lets browser-based MCP apps send their protocol version when they read the public resource page. Off blocks that header again.",
  releaseRisk: {
    risk: "small",
    highRisk: "access",
    reason: "Only widens the allowed request headers on a public document that never reads cookies. Token and consent checks are unchanged.",
    harmEvidence: {
      harm: "auth-bypass",
      scenario: "If this route began returning caller-specific data, open CORS headers would let any website read it.",
    },
  },
} as const satisfies FeatureFlagDefinition;
