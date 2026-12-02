import type { FeatureFlagDefinition } from "../definitions";
export const HTPR_9865_QUIET_AGENT_MOVES_FLAG = "htpr-9865-quiet-agent-moves";
export default {
  key: HTPR_9865_QUIET_AGENT_MOVES_FLAG,
  kind: "improvement",
  defaultMode: "EVERYONE",
  shippedOn: "2026-12-02",
  description: "Automated agent chores, such as agent column moves, show only in the Inbox Agents tab, not in board tabs or All.",
  releaseRisk: { risk: "small", reason: "Changes only which Inbox tabs list agent chores. Every chore stays in the Agents tab; no notice is archived, read or deleted." },
} as const satisfies FeatureFlagDefinition;
