import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9939_INSTANT_TICKET_OPEN_FLAG = "htpr-9939-instant-ticket-open";

export default {
  key: HTPR_9939_INSTANT_TICKET_OPEN_FLAG,
  kind: "improvement",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-03",
  description: "Opens a ticket from the board on the first frame from cached data, and loads the comment and description editors only when you start writing.",
  releaseRisk: {
    risk: "small",
    reason: "Changes when the ticket page and its editors load, not what they save. Off restores the background preload and the always-mounted editors.",
  },
} as const satisfies FeatureFlagDefinition;
