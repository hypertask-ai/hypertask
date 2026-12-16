import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9367_FEEDBACK_REOPEN_FRICTION_FLAG = "htpr-9367-feedback-reopen-friction";

export default {
  key: HTPR_9367_FEEDBACK_REOPEN_FRICTION_FLAG,
  kind: "improvement",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-16",
  description: "Friction, missing and idea feedback carries an agent-friction label beside ai-feedback, a repeat of a closed feedback fingerprint reopens that ticket to Backlog instead of opening a duplicate, and an internal agent's short scrubbed error text is kept on the tally comment. Off restores one label, new duplicate tickets and dropped free text.",
  releaseRisk: {
    risk: "small",
    reason: "Stores scrubbed short error text on agent feedback tickets and reopens closed feedback tickets. Off restores the old privacy drop and duplicate filing.",
    highRisk: "access",
    harmEvidence: {
      harm: "private-data-exposure",
      scenario: "If the error-text scrubbing missed a secret or customer detail, that text would be stored on the shared feedback board where other readers can see it.",
    },
  },
} as const satisfies FeatureFlagDefinition;
