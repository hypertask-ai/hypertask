import type { Agent } from "@prisma/client";
import type { AgentId } from "@/lib/ids";

function activityFromAgent(activityBody: unknown): Record<string, unknown> | null {
  if (activityBody === null || typeof activityBody !== "object") return null;
  const data = (activityBody as Record<string, unknown>).data;
  if (data === null || typeof data !== "object") return null;
  const fromAgent = (data as Record<string, unknown>).fromAgent;
  if (fromAgent === null || typeof fromAgent !== "object") return null;
  return fromAgent as Record<string, unknown>;
}

function isAgentId(id: unknown): id is AgentId {
  return typeof id === "string" && id.length > 0;
}

export function activityAgentId(activityBody: unknown): AgentId | null {
  const id = activityFromAgent(activityBody)?.id;
  return isAgentId(id) ? id : null;
}

export function activityAgentDisplayName(activityBody: unknown): string | null {
  const displayName = activityFromAgent(activityBody)?.displayName;
  return typeof displayName === "string" && displayName.trim().length > 0
    ? displayName
    : null;
}

export const actingAgentSelect = {
  id: true,
  userId: true,
  displayName: true,
  photoURL: true,
} as const;

export type ActingAgent = Pick<Agent, keyof typeof actingAgentSelect>;
