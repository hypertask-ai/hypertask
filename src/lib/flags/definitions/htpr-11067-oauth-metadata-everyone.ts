import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_11067_OAUTH_METADATA_EVERYONE_FLAG = "htpr-11067-oauth-metadata-everyone";

export default {
  key: HTPR_11067_OAUTH_METADATA_EVERYONE_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-27",
  defaultMode: "EVERYONE",
  description: "On advertises OAuth refresh_token in public discovery metadata only when refresh tokens are enabled for Everyone. Off restores the earlier owner-scoped metadata check.",
  releaseRisk: {
    risk: "small",
    highRisk: "access",
    reason: "Only changes whether public OAuth discovery advertises refresh_token before the refresh-token flag reaches Everyone. Token issuance stays unchanged and Off restores the prior check.",
    harmEvidence: {
      harm: "auth-bypass",
      scenario: "This route serves the public OAuth authorization server metadata that clients use to negotiate login grant types. Advertising unsupported or unintended grants could break client authentication or weaken grant negotiation.",
    },
  },
} as const satisfies FeatureFlagDefinition;
