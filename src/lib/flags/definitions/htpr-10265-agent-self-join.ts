import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10265_AGENT_SELF_JOIN_FLAG = "htpr-10265-agent-self-join";

export default {
  key: HTPR_10265_AGENT_SELF_JOIN_FLAG,
  kind: "feature",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-11",
  description: "On lets an owned agent add itself to any team board its human owns or administers, including a board in another team and a brand-new agent on no board yet, through project invite and agents update. Off keeps both refusals.",
  releaseRisk: {
    risk: "small",
    highRisk: "access",
    reason: "An owned agent gains board membership its own human could already invite it to, and every other grant keeps its existing checks.",
    harmEvidence: {
      harm: "auth-bypass",
      scenario: "A self-join path that skipped the owner, board, team or credential check would let an agent read a board its human cannot open.",
    },
  },
} as const satisfies FeatureFlagDefinition;
