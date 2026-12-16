import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_7881_CHAT_BOARD_SCOPE_FLAG = "htpr-7881-chat-board-scope";

export default {
  key: HTPR_7881_CHAT_BOARD_SCOPE_FLAG,
  kind: "feature",
  defaultMode: "OWNER_AND_QA",
  shippedOn: "2026-12-16",
  description:
    "In full-screen chat, picking a board loads that board's skills in the / menu. With All boards picked, the / menu lists personal skills and shows one line asking to pick a board for board skills.",
  releaseRisk: {
    risk: "small",
    reason:
      "Only changes which skills the chat / menu lists. Board skills still pass the skills API's board access check. Off keeps today's menu.",
  },
} as const satisfies FeatureFlagDefinition;
