import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_11407_OAUTH_MCP_RESOURCE_405_FLAG = "htpr-11407-oauth-mcp-resource-405";

export default {
  key: HTPR_11407_OAUTH_MCP_RESOURCE_405_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-29",
  defaultMode: "EVERYONE",
  description: "On explains which methods the public MCP resource discovery page accepts. Off sends an empty refusal.",
  releaseRisk: {
    risk: "small",
    highRisk: "access",
    reason: "Only changes the text and headers of a refusal. The methods stay refused, and token and consent checks are unchanged.",
    harmEvidence: {
      harm: "auth-bypass",
      scenario: "If a refused method began returning caller-specific data, open CORS headers would let any website read it.",
    },
  },
} as const satisfies FeatureFlagDefinition;
