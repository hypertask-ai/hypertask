import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10896_SHARED_AGENT_RATE_LIMIT_FLAG = "htpr-10896-shared-agent-rate-limit";

export default {
  key: HTPR_10896_SHARED_AGENT_RATE_LIMIT_FLAG,
  kind: "improvement",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-26",
  description: "Agent and command-line API calls are counted in one shared place, so the calls left number goes down steadily and the per-minute limit holds across all servers. Off counts calls separately on each server.",
  releaseRisk: {
    risk: "new",
    highRisk: "access",
    reason: "The limits stay the same, but calls spread over many servers now add up, so a very busy agent can reach its limit sooner. If the shared counter fails, each server counts on its own. Off restores separate counts.",
    harmEvidence: {
      harm: "private-data-exposure",
      scenario: "If the shared count failed without its fallback, a stolen agent token could read private board data without a per-minute ceiling.",
    },
  },
} as const satisfies FeatureFlagDefinition;
