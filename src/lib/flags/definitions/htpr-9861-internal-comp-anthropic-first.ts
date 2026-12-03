import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9861_INTERNAL_COMP_ANTHROPIC_FIRST_FLAG =
  "htpr-9861-internal-comp-anthropic-first";

export default {
  key: HTPR_9861_INTERNAL_COMP_ANTHROPIC_FIRST_FLAG,
  kind: "bugfix",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-02",
  description:
    "Hypertask's own comped team runs Auto AI and Claude calls on the monthly gifted Anthropic credit before any leftover saved key. A key set to Always use still wins. Off keeps leftover saved keys first.",
  releaseRisk: {
    risk: "small",
    highRisk: "money",
    reason: "Changes who pays for Claude calls on Hypertask's own internal team; customer teams are unchanged.",
    harmEvidence: {
      harm: "charge",
      scenario: "A wrong team check sends a customer team's Claude calls to Hypertask's Anthropic credit, or keeps Hypertask's team on an empty DeepSeek key that fails with Insufficient Balance.",
    },
  },
} as const satisfies FeatureFlagDefinition;
