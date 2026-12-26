import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10709_MCP_OAUTH_REFRESH_FLAG = "htpr-10709-mcp-oauth-refresh";

export default {
  key: HTPR_10709_MCP_OAUTH_REFRESH_FLAG,
  kind: "improvement",
  shippedOn: "2026-12-26",
  defaultMode: "OWNER_AND_QA",
  description: "On gives connected apps that registered for refresh a 1-hour login that renews itself, and advertises that support. Off keeps their 90-day login. Agent logins never receive a refresh token.",
  releaseRisk: {
    risk: "new",
    highRisk: "access",
    reason: "Extends the existing rotating mobile login to registered MCP clients and shortens their access token from 90 days to 1 hour.",
    harmEvidence: {
      harm: "auth-bypass",
      scenario: "Refresh rows store no agent or team scope, so a refresh token issued to an agent login would renew into a full user login.",
    },
  },
} as const satisfies FeatureFlagDefinition;
