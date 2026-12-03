import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9890_TASK_DETAIL_LAYOUT_STABILITY_FLAG = "htpr-9890-task-detail-layout-stability";

export default {
  key: HTPR_9890_TASK_DETAIL_LAYOUT_STABILITY_FLAG,
  kind: "bugfix",
  defaultMode: "EVERYONE",
  shippedOn: "2026-12-03",
  description:
    "Ticket pages paint their tags with the first load, and the phone info card stays on screen while the page wakes up.",
  releaseRisk: {
    risk: "small",
    reason:
      "Sends the ticket's existing tags with the page and keeps the already-rendered phone info card mounted. No new UI, data or permission; Off restores the late tags read and the current phone card timing.",
  },
} as const satisfies FeatureFlagDefinition;
