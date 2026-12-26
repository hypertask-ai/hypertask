import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_10738_STEADY_TICKET_ROWS_FLAG = "htpr-10738-steady-ticket-rows";

export default {
  key: HTPR_10738_STEADY_TICKET_ROWS_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-26",
  defaultMode: "EVERYONE",
  description:
    "Draws a ticket's attachments, reactions and sub-task rows in the first paint at their real height. Off restores adding them once the page wakes up, which pushes the ticket down.",
  releaseRisk: {
    risk: "small",
    reason: "Shows rows the ticket already has a few seconds sooner; no new controls and no data changes.",
  },
} as const satisfies FeatureFlagDefinition;
