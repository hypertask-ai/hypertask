import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_8043_ANSWER_BUTTONS_FLAG = "htpr-8043-answer-buttons";

export default {
  key: HTPR_8043_ANSWER_BUTTONS_FLAG,
  kind: "feature",
  shippedOn: "2026-12-16",
  defaultMode: "OWNER_AND_QA",
  description: "AI chat shows 2 to 4 clickable answer buttons under the latest assistant question. Tapping one sends that answer. Off hides the buttons.",
  releaseRisk: {
    risk: "small",
    reason: "Visible AI chat answer buttons behind Owner and QA. Sends only the clicked answer through the existing chat send flow; no data, billing, or access path changes.",
  },
} as const satisfies FeatureFlagDefinition;
