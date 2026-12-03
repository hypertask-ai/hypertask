import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9364_AGENT_SELF_PROFILE_FLAG = "htpr-9364-agent-self-profile";

export default {
  key: HTPR_9364_AGENT_SELF_PROFILE_FLAG,
  kind: "feature",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-02",
  description:
    "An agent key can change that same agent's display name and picture through PATCH /api/mcp/agents/{id}. Off keeps the old refusal.",
  releaseRisk: {
    risk: "small",
    highRisk: "access",
    reason:
      "Adds a self-only write for an agent's own name and picture. Another agent's id is refused, owner and management updates are unchanged, and Off restores the refusal.",
    harmEvidence: {
      harm: "auth-bypass",
      scenario: "If the own-id check slipped, one agent key could rename or repicture another of its owner's agents and pass as that agent on the board.",
    },
  },
} as const satisfies FeatureFlagDefinition;
