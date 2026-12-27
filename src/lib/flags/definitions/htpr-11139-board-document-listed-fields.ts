import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_11139_BOARD_DOCUMENT_LISTED_FIELDS_FLAG = "htpr-11139-board-document-listed-fields";

export default {
  key: HTPR_11139_BOARD_DOCUMENT_LISTED_FIELDS_FLAG,
  kind: "bugfix",
  shippedOn: "2026-12-27",
  defaultMode: "OWNER_AND_QA",
  description:
    "Sends only named board, team and member fields with the first page, and logs why a first page could not be prepared. Off restores removing private fields one by one, without the log.",
  releaseRisk: {
    risk: "new",
    reason: "Changes how the server builds the first board screen for every visitor. Same cards, columns and controls, no data changes.",
  },
} as const satisfies FeatureFlagDefinition;
