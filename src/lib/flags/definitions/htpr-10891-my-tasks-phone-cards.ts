import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10891_MY_TASKS_PHONE_CARDS_FLAG = "htpr-10891-my-tasks-phone-cards";

export default {
  key: HTPR_10891_MY_TASKS_PHONE_CARDS_FLAG,
  kind: "improvement",
  shippedOn: "2026-12-26",
  defaultMode: "OWNER_AND_QA",
  description: "On shows My Tasks on a phone as board cards with full titles and the page name in the top bar. Off keeps the table that runs off the side of the screen.",
  releaseRisk: {
    risk: "new",
    reason: "Changes how one screen looks on phones only; the same tasks, order, groups and filters stay.",
  },
} as const satisfies FeatureFlagDefinition;
