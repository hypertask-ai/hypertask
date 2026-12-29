import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_11134_WITH_PROJECT_ACCESS_FLAG = "htpr-11134-with-project-access";

export default {
  key: HTPR_11134_WITH_PROJECT_ACCESS_FLAG,
  kind: "improvement",
  defaultMode: "EVERYONE",
  shippedOn: "2026-12-27",
  description: "Board planning, agent status, time reports and velocity keep the board access check when another filter is added. Off restores the old combined filter.",
  releaseRisk: {
    risk: "small",
    highRisk: "access",
    reason: "Four board reads require both the access check and the added filter. Off restores the old filter, where an added filter could replace the access check.",
    harmEvidence: {
      harm: "private-data-exposure",
      scenario: "An agent could read time entries from a board it was never granted because the board admin filter replaced its access check.",
    },
  },
} as const satisfies FeatureFlagDefinition;
