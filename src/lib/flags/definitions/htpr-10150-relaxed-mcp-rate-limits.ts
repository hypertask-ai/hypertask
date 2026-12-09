import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10150_RELAXED_MCP_RATE_LIMITS_FLAG = "htpr-10150-relaxed-mcp-rate-limits";

export default {
  key: HTPR_10150_RELAXED_MCP_RATE_LIMITS_FLAG,
  kind: "improvement",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-09",
  description: "Agent and command-line credentials get wider per-minute MCP rate limits, 600 for standard tokens and 2400 for agents, so several sessions on one host stop stalling. Off restores 120 and 600.",
  releaseRisk: {
    risk: "small",
    highRisk: "access",
    reason: "Only the per-minute counters change, and the budgets stay finite. Off restores the 120 and 600 ceilings; authentication and every other check is untouched.",
    harmEvidence: {
      harm: "private-data-exposure",
      scenario: "A wider per-minute ceiling lets one credential read more private board data per minute before the limiter answers 429, so a stolen token keeps more headroom.",
    },
  },
} as const satisfies FeatureFlagDefinition;
