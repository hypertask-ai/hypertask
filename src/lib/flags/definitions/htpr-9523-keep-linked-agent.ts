import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_9523_KEEP_LINKED_AGENT_FLAG = "htpr-9523-keep-linked-agent";

export default {
  key: HTPR_9523_KEEP_LINKED_AGENT_FLAG,
  kind: "bugfix",
  defaultMode: "EVERYONE",
  shippedOn: "2026-12-02",
  description: "A link that names a sidebar agent keeps that agent's chat open while the sidebar loads, instead of falling back to the plain AI chat.",
  related: ["htpr-7518-agent-sidebar-chats"],
  releaseRisk: {
    risk: "small",
    reason: "Only links with a sidebarAgent parameter change: they show the existing chat loading state until the named agent opens, and an unknown agent still falls back to the AI chat. Off restores the previous reset.",
  },
} as const satisfies FeatureFlagDefinition;
