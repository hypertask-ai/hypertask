import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10932_PAGES_WITH_TICKET_FLAG = "htpr-10932-pages-with-ticket";

export default {
  key: HTPR_10932_PAGES_WITH_TICKET_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-26",
  defaultMode: "OWNER_AND_QA",
  description:
    "Sends a ticket's linked pages together with the ticket, so the list no longer pushes the text down after opening. Off restores loading the list afterwards.",
  releaseRisk: {
    risk: "new",
    reason: "Adds a read of linked pages to opening a ticket, with the same access rule as the existing list. No data changes.",
  },
} as const satisfies FeatureFlagDefinition;
