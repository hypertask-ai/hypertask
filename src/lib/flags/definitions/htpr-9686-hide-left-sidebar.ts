import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9686_HIDE_LEFT_SIDEBAR_FLAG = "htpr-9686-hide-left-sidebar";

export default {
  key: HTPR_9686_HIDE_LEFT_SIDEBAR_FLAG,
  kind: "improvement",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-01",
  description: "Hide or show the left sidebar with Ctrl+K, Cmd/Ctrl+\\ or the reveal tab, saved per person.",
  releaseRisk: {
    risk: "small",
    reason: "Visible layout option under design review. The sidebar stays visible until a person hides it; Off always shows it and ignores the saved choice.",
  },
} as const satisfies FeatureFlagDefinition;
