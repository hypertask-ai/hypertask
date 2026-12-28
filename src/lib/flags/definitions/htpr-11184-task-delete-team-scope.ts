import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_11184_TASK_DELETE_TEAM_SCOPE_FLAG = "htpr-11184-task-delete-team-scope";

export default {
  key: HTPR_11184_TASK_DELETE_TEAM_SCOPE_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-27",
  defaultMode: "EVERYONE",
  description: "On lets an agent limited to one team trash tickets only on that team's boards. Off lets it trash tickets on other teams' boards it can reach again.",
  releaseRisk: {
    risk: "small",
    highRisk: "access",
    reason: "Adds the agent's team limit to the ticket lookup the trash route already makes. People and agents without a team limit are unaffected.",
    harmEvidence: {
      harm: "auth-bypass",
      scenario: "An agent limited to one team posts a ticket id from another team's board that it was added to, and that ticket and its subtasks go to the trash.",
    },
  },
} as const satisfies FeatureFlagDefinition;
