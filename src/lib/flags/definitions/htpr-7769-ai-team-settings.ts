import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_7769_AI_TEAM_SETTINGS_FLAG = "htpr-7769-ai-team-settings";

export default {
  key: HTPR_7769_AI_TEAM_SETTINGS_FLAG,
  kind: "feature",
  shippedOn: "2026-12-02",
  defaultMode: "OWNER_AND_QA",
  description: "The AI chat beside Settings can propose board label, board role and team member removal changes on the team open in Settings only. Every change needs Apply on the app card. Off keeps these changes manual.",
  releaseRisk: {
    risk: "new",
    highRisk: "access",
    reason: "AI can propose removing a team member or changing a board role. The server binds each proposal to the open team, rechecks the person's team access on Apply and Undo, and only the team owner can change people or roles.",
    harmEvidence: {
      harm: "auth-bypass",
      scenario: "A plain member, or someone with access to two teams, could remove a person or raise a role on a team they do not own if the server trusted the team named in the chat.",
    },
  },
} as const satisfies FeatureFlagDefinition;
