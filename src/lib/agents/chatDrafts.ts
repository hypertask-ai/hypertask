import type { AgentId, UserId } from "@/lib/ids";

const PREFIX = "agentChat.draft";

function key(userId: UserId | number, agentId: AgentId | string): string {
  return `${PREFIX}.${userId}.${agentId}`;
}

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function readDraft(userId: UserId | number, agentId: AgentId | string): string {
  try {
    return storage()?.getItem(key(userId, agentId)) ?? "";
  } catch {
    return "";
  }
}

export function writeDraft(userId: UserId | number, agentId: AgentId | string, text: string): void {
  const store = storage();
  if (!store) return;
  try {
    if (text.trim() === "") store.removeItem(key(userId, agentId));
    else store.setItem(key(userId, agentId), text);
  } catch {
  }
}

