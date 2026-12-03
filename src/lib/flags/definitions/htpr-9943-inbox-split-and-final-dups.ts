import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9943_INBOX_SPLIT_AND_FINAL_DUPS_FLAG = "htpr-9943-inbox-split-and-final-dups";

export default {
  key: HTPR_9943_INBOX_SPLIT_AND_FINAL_DUPS_FLAG,
  kind: "improvement",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-03",
  description: "Loads the Inbox split pane only when a row needs it and stops the last duplicate startup requests on boards, My Tasks, and the MCP token.",
  releaseRisk: {
    risk: "small",
    reason: "Reuses the same routes and response fields, only loading the split pane scripts later and merging the connect overlay onto the pointer request. Off restores the eager preload, the phone dock on desktop, and the duplicate requests.",
  },
} as const satisfies FeatureFlagDefinition;
