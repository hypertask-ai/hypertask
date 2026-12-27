import type { AgentId, UserId } from "@/lib/ids";

const PREFIX = "agentChat.draft";

function key(userId: UserId | number, agentId: AgentId | string): string {
  return `${PREFIX}.${userId}.${agentId}`;
}

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch (error) {
    console.warn("[chatDrafts] Could not open local storage", error instanceof Error ? error.message : "unknown");
    return null;
  }
}

export function readDraft(userId: UserId | number, agentId: AgentId | string): string {
  try {
    return storage()?.getItem(key(userId, agentId)) ?? "";
  } catch (error) {
    console.warn("[chatDrafts] Could not read the draft", error instanceof Error ? error.message : "unknown");
    return "";
  }
}

export function writeDraft(userId: UserId | number, agentId: AgentId | string, text: string): void {
  const store = storage();
  if (!store) return;
  try {
    if (text.trim() === "") store.removeItem(key(userId, agentId));
    else store.setItem(key(userId, agentId), text);
  } catch (error) {
    console.warn("[chatDrafts] Could not save the draft", error instanceof Error ? error.message : "unknown");
  }
}

