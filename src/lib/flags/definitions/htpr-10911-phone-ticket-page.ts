import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10911_PHONE_TICKET_PAGE_FLAG = "htpr-10911-phone-ticket-page";

export default {
  key: HTPR_10911_PHONE_TICKET_PAGE_FLAG,
  kind: "improvement",
  shippedOn: "2026-12-26",
  defaultMode: "OWNER_AND_QA",
  description: "On gives a ticket on a phone a Back button that stays and puts the text near the top, with the other fields one tap away. Off keeps the tall title and the fields first.",
  releaseRisk: {
    risk: "new",
    reason: "Changes the layout of one page on phones only; every field and action stays available.",
  },
} as const satisfies FeatureFlagDefinition;
