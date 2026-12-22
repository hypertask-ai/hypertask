import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10584_PARALLEL_MCP_AUTH_FLAG = "htpr-10584-parallel-mcp-auth";

export default {
  key: HTPR_10584_PARALLEL_MCP_AUTH_FLAG,
  kind: "improvement",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-22",
  description: "MCP and agent sign-in checks the account, revoked tokens, the OAuth app and the agent at the same time instead of one after another, so each MCP call starts faster. Off restores the one-by-one checks.",
  releaseRisk: {
    risk: "small",
    highRisk: "access",
    reason: "The same checks run in the same refusal order and every failure still refuses the token. Only the reads overlap in time. Off restores the one-by-one reads.",
    harmEvidence: {
      harm: "auth-bypass",
      scenario: "If a parallel read result were matched to the wrong check, a revoked token or removed agent could be accepted and reach private board data.",
    },
  },
} as const satisfies FeatureFlagDefinition;
