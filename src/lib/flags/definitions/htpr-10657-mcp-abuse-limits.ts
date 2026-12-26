import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10657_MCP_ABUSE_LIMITS_FLAG = "htpr-10657-mcp-abuse-limits";

export default {
  key: HTPR_10657_MCP_ABUSE_LIMITS_FLAG,
  kind: "improvement",
  shippedOn: "2026-12-25",
  defaultMode: "EVERYONE",
  description: "On runs Code Mode scripts in a killable worker thread and rate limits MCP transport requests. Off runs scripts on the main thread with no transport limit.",
  releaseRisk: {
    risk: "small",
    reason: "Hardens an existing endpoint. Off restores the previous runner and leaves per-tool limits in place.",
  },
} as const satisfies FeatureFlagDefinition;
