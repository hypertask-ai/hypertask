import type { FeatureFlagDefinition } from "../definitions";
export const HTPR_9865_QUIET_AGENT_MOVES_FLAG = "htpr-9865-quiet-agent-moves";
export default {
  key: HTPR_9865_QUIET_AGENT_MOVES_FLAG,
  kind: "improvement",
  defaultMode: "EVERYONE",
  shippedOn: "2026-12-02",
  description: "Column moves no longer create a TaskMoved inbox notice, push or email for anyone, whether a person, an agent or Hyper AI moved the task. Move to Inbox, mentions, replies and blockers still notify.",
  releaseRisk: { risk: "small", reason: "Only stops new TaskMoved notices, pushes and emails. Existing notices, Move to Inbox, mentions, replies and blockers are unchanged; Off restores TaskMoved notices." },
} as const satisfies FeatureFlagDefinition;
