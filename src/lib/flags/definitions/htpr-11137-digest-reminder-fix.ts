import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_11137_DIGEST_REMINDER_FIX_FLAG = "htpr-11137-digest-reminder-fix";

export default {
  key: HTPR_11137_DIGEST_REMINDER_FIX_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-28",
  defaultMode: "OWNER_AND_QA",
  description: "On emails comments that arrive while a summary email is being sent, and saves reminders on the ticket's own board. Off restores the previous summary emails and uses the board in the reminder request.",
  releaseRisk: {
    risk: "small",
    highRisk: "customer-email",
    reason: "Changes when a ticket's summary email window closes and which board a reminder is saved on. Recipients, email content and opt-outs are unchanged.",
    harmEvidence: {
      harm: "customer-email",
      scenario: "If the summary window closes at the wrong moment, a person following a ticket gets the same comment emailed twice or never gets it.",
    },
  },
} as const satisfies FeatureFlagDefinition;
