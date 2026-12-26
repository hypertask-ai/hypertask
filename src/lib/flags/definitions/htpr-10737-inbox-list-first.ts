import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10737_INBOX_LIST_FIRST_FLAG = "htpr-10737-inbox-list-first";

export default {
  key: HTPR_10737_INBOX_LIST_FIRST_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-26",
  defaultMode: "OWNER_AND_QA",
  description:
    "Sends the desktop inbox list with the first page when the AI chat opens by default, as phone already does. Off restores loading the list after an empty page.",
  releaseRisk: {
    risk: "new",
    reason: "Changes what the server draws first on the desktop inbox and restores the saved chat width there. Same rows, no new controls, no data changes.",
  },
} as const satisfies FeatureFlagDefinition;
