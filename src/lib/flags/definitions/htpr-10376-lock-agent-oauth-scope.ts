import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10376_LOCK_AGENT_OAUTH_SCOPE_FLAG = "htpr-10376-lock-agent-oauth-scope";

export default {
  key: HTPR_10376_LOCK_AGENT_OAUTH_SCOPE_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-16",
  defaultMode: "OWNER_AND_QA",
  description: "On locks OAuth authorization code rows during /oauth/token exchange and guards agent binding updates atomically on unused unexpired codes. Off restores legacy unlocked reads.",
  releaseRisk: {
    risk: "small",
    highRisk: "access",
    reason: "Locks the OAuthAuthorizationCode row inside the token exchange transaction and guards agent binding updates atomically so concurrent agent binds cannot mint full human tokens or rewrite used codes.",
    harmEvidence: {
      harm: "auth-bypass",
      scenario: "Without transactional locking between /oauth/token and /api/oauth/authorization-code/agent, a concurrent agent bind can race token exchange and mint an unscoped human OAuth token or rewrite an already-used code.",
    },
  },
} as const satisfies FeatureFlagDefinition;
