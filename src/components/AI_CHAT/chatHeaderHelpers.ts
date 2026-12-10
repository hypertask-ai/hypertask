import type { SidebarChatAgent, SidebarChatContext } from "@/app/agents/chat/agentChatTypes";
import type { IChatSession } from "@/models/model";
import {
  AI_CHAT_AUTO_OPEN_DEFAULTS,
  AI_CHAT_AUTO_OPEN_KEYS,
  type AiChatAutoOpenKey,
  type AiChatAutoOpenPreferences,
} from "@/lib/aiChat/autoOpenPreferences";

export type HistorySession = Pick<IChatSession, "id" | "title" | "updatedAt" | "createdAt" | "agentId"> & { agentName?: string };

export type ChatHistoryGroups = {
  today: HistorySession[];
  previous7Days: HistorySession[];
  older: HistorySession[];
};

export type AiChatOpenPreferenceWriter = {
  enabled: boolean;
  setPreference: (key: AiChatAutoOpenKey, value: boolean) => void;
};

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export const RECENT_AGENT_COUNT = 3;

export function getSessionUpdatedTime(session: HistorySession): number {
  const t = new Date(session.updatedAt).getTime();
  return Number.isNaN(t) ? 0 : t;
}

export function partitionSessionsByRecency(sessions: HistorySession[], withToday = false): ChatHistoryGroups {
  const cutoff = Date.now() - 7 * MS_PER_DAY;
  const startOfToday = new Date().setHours(0, 0, 0, 0);
  const today: HistorySession[] = [];
  const previous7Days: HistorySession[] = [];
  const older: HistorySession[] = [];
  for (const s of sessions) {
    const updated = getSessionUpdatedTime(s);
    (withToday && updated >= startOfToday ? today : updated >= cutoff ? previous7Days : older).push(s);
  }
  return { today, previous7Days, older };
}

const latestAgentSessionTime = (agent: SidebarChatAgent): number =>
  Math.max(0, ...(agent.sessions ?? []).map((session) => {
    const time = new Date(session.updatedAt).getTime();
    return Number.isNaN(time) ? 0 : time;
  }));

export function filterAgentsByQuery(agents: SidebarChatAgent[], query: string): SidebarChatAgent[] {
  const needle = query.trim().toLowerCase();
  return needle ? agents.filter((agent) => agent.displayName.toLowerCase().includes(needle)) : agents;
}

export function visibleDropdownAgents(agents: SidebarChatAgent[], query: string, showAll: boolean): SidebarChatAgent[] {
  const sorted = [...agents].sort((a, b) => latestAgentSessionTime(b) - latestAgentSessionTime(a) || a.displayName.localeCompare(b.displayName));
  const matches = filterAgentsByQuery(sorted, query);
  return showAll || query.trim() ? matches : matches.slice(0, RECENT_AGENT_COUNT);
}

export function resolveSidebarTitle(sidebarChats: SidebarChatContext | undefined, currentSessionTitle: string | undefined): string | undefined {
  return sidebarChats?.target.kind === "ai"
    ? currentSessionTitle || "AI chat"
    : sidebarChats?.target.agent.displayName;
}

export function resolveKeepAiChatClosed(prefs: { enabled: boolean; values: AiChatAutoOpenPreferences }, legacy: boolean): boolean {
  return prefs.enabled ? AI_CHAT_AUTO_OPEN_KEYS.every((key) => !prefs.values[key]) : legacy;
}

export function applyKeepAiChatClosed(
  closed: boolean,
  prefs: AiChatOpenPreferenceWriter,
  setLegacy: (closed: boolean) => void,
): void {
  if (!prefs.enabled) {
    setLegacy(closed);
    return;
  }
  AI_CHAT_AUTO_OPEN_KEYS.forEach((key) => prefs.setPreference(key, closed ? false : AI_CHAT_AUTO_OPEN_DEFAULTS[key]));
}

export function resolveTalkingAgentSessionTitle(
  sidebarChats: SidebarChatContext | undefined,
  talkingAgent: SidebarChatAgent | undefined,
  sessionId: string | null | undefined,
): string | undefined {
  if (!talkingAgent) return undefined;
  return sidebarChats?.agents.find((agent) => agent.id === talkingAgent.id)?.sessions?.find((session) => session.id === sessionId)?.title;
}
