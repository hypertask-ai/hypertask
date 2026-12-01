import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9365_REMOVE_AGENTS_FLAG = "htpr-9365-remove-agents";

export default {
  key: HTPR_9365_REMOVE_AGENTS_FLAG,
  kind: "improvement",
  defaultMode: "EVERYONE",
  shippedOn: "2026-11-30",
  description:
    "A task update takes remove_agents, a list of agent ids or display names, and drops exactly those agent assignees while people stay assigned. Off refuses the field, so an agent still has to clear every assignee and re-add itself.",
  related: ["htpr-9050-section-columns"],
  releaseRisk: {
    risk: "small",
    reason:
      "Only removes an agent assignee row from a ticket the caller can already write to, never a person and never on a board the caller cannot write. The same agent can be assigned again.",
  },
} as const satisfies FeatureFlagDefinition;
