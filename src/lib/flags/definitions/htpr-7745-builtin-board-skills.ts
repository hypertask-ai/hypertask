import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_7745_BUILTIN_BOARD_SKILLS_FLAG = "htpr-7745-builtin-board-skills";

export default {
  key: HTPR_7745_BUILTIN_BOARD_SKILLS_FLAG,
  kind: "feature",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-16",
  description:
    "Every board offers five built-in skills: inbox triage, board triage, catch me up, decisions, and write a ticket.",
  releaseRisk: {
    risk: "small",
    reason:
      "Adds starter skills to the list and slash use. A board skill with the same slug overrides or disables the built-in. Off removes them.",
  },
} as const satisfies FeatureFlagDefinition;
