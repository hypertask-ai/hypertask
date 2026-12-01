import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9816_MCP_CODE_MODE_FLAG = "htpr-9816-mcp-code-mode";

export default {
  key: HTPR_9816_MCP_CODE_MODE_FLAG,
  kind: "feature",
  shippedOn: "2026-12-01",
  defaultMode: "OWNER_AND_QA",
  description: "On adds MCP operation search and sandboxed JavaScript workflows using the caller's existing permissions. Off keeps both Code Mode tools unavailable.",
  releaseRisk: {
    risk: "new",
    highRisk: "access",
    reason: "Executes caller-supplied JavaScript with an authenticated MCP operation bridge.",
    harmEvidence: {
      harm: "auth-bypass",
      scenario: "A sandbox escape or incorrectly scoped bridge could expose server secrets or let a script read or change another board without permission.",
    },
  },
} as const satisfies FeatureFlagDefinition;
