import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9896_SKIP_DELETED_REMINDERS_FLAG = "htpr-9896-skip-deleted-reminders";

export default {
  key: HTPR_9896_SKIP_DELETED_REMINDERS_FLAG,
  kind: "bugfix",
  defaultMode: "EVERYONE",
  shippedOn: "2026-12-03",
  description: "The background reminder sweep skips reminders on deleted tickets, so they stop costing work every minute and fire again if the ticket is restored.",
  releaseRisk: {
    risk: "small",
    reason: "Only reminders on tickets in the trash are skipped; their rows stay untouched and fire once the ticket is restored. Off keeps the previous query.",
  },
} as const satisfies FeatureFlagDefinition;
