import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_7925_FREE_AUTO_AI_CAP_FLAG = "htpr-7925-free-auto-ai-cap";

export default {
  key: HTPR_7925_FREE_AUTO_AI_CAP_FLAG,
  kind: "improvement",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-02",
  description:
    "Free teams: automatic AI (summaries, task questions) stops at a lower monthly cap and runs only on boards a person opened or edited in the last 14 days. Off keeps the 10x manual allowance cap and every board eligible.",
  releaseRisk: {
    risk: "small",
    highRisk: "money",
    reason: "Changes how much Hypertask-funded automatic AI a Free team can spend each month and which boards may spend it.",
    harmEvidence: {
      harm: "charge",
      scenario: "A wrong cap or board check lets Free teams keep running automatic summaries Hypertask pays for, as with the Free team that spent $4.95 with no manual AI use.",
    },
  },
} as const satisfies FeatureFlagDefinition;
