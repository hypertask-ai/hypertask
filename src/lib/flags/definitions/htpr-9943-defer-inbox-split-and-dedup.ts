import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9943_DEFER_INBOX_SPLIT_AND_DEDUP_FLAG = "htpr-9943-defer-inbox-split-and-dedup";

export default {
  key: HTPR_9943_DEFER_INBOX_SPLIT_AND_DEDUP_FLAG,
  kind: "improvement",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-16",
  description: "Loads the Inbox split pane only when its rows render and removes duplicate board pointer, empty My Tasks overdue, and passive MCP token startup calls.",
  releaseRisk: {
    risk: "small",
    reason: "Reuses existing routes and response fields, delays split pane preloading, and skips startup work whose result is empty or generated on demand. Off restores the earlier requests.",
  },
} as const satisfies FeatureFlagDefinition;
