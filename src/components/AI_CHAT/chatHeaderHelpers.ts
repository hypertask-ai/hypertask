import { useRef, useState } from "react";
import toast from "react-hot-toast";
import type { SidebarChatAgent, SidebarChatContext } from "@/app/agents/chat/agentChatTypes";
import type { IChatSession } from "@/models/model";
import type { ChatWindowControls } from "@/lib/aiChat/chatWindows";
import { buildFullScreenChatPath } from "@/lib/aiChatDisplayMode";
import { notifyError } from "@/lib/errors/userError";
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

type Setter<T> = (value: T) => void;

export type ChatHeaderActionsInput = {
  setIsDropdownOpen: Setter<boolean>; setIsOverflowOpen: Setter<boolean>; setAiChatPinned: Setter<boolean>; setKeepAiChatClosed: Setter<boolean>; setAiChatExplicitOpenAt: Setter<number>; setShowAiChatInterface: Setter<boolean>; setAiChatAutoOpenSuppressed: Setter<boolean>;
  sidebarChats?: SidebarChatContext; resolvedSessionId?: string | null; chatWindowControls?: ChatWindowControls; editor?: { view: { dom: { focus: () => void } } } | null; isFullScreenChat: boolean; isMbl: boolean; isSidebarMode: boolean; aiChatPinned: boolean; keepAiChatClosed: boolean;
  router: { push: (path: string) => void }; startNewSession: () => Promise<unknown>; selectSession: (id: string) => void; deleteSession: (id: string) => Promise<unknown>; togglePopover: () => void; minimizeChat: () => void; toggleSidebarMode: () => void; toggleRenameChatModal: () => void;
};

export function useChatHeaderActions(input: ChatHeaderActionsInput) {
  const [isStartingNewSession, setIsStartingNewSession] = useState(false);
  const isStartingNewSessionRef = useRef(false);
  const { setIsDropdownOpen, setIsOverflowOpen, setAiChatPinned, setKeepAiChatClosed, setAiChatExplicitOpenAt, setShowAiChatInterface, setAiChatAutoOpenSuppressed } = input;
  const { sidebarChats, resolvedSessionId, chatWindowControls, editor, isFullScreenChat, isMbl, isSidebarMode, aiChatPinned, keepAiChatClosed } = input;
  const { router, startNewSession, selectSession, deleteSession, togglePopover, minimizeChat, toggleSidebarMode, toggleRenameChatModal } = input;

  const handleStartNewSession = async () => {
    if (isStartingNewSessionRef.current) return;
    if (chatWindowControls) {
      const opened = await chatWindowControls.openNewChatWindow();
      if (!opened && chatWindowControls.atCapacity) toast("Close a chat window to open another chat.");
      return;
    }
    isStartingNewSessionRef.current = true;
    setIsStartingNewSession(true);
    try {
      sidebarChats?.onSelect({ kind: "ai" });
      await startNewSession();
      setTimeout(() => {
        try {
          editor?.view.dom.focus();
        } catch (error) {
          console.warn("[chatHeaderHelpers] Could not focus the chat editor", error instanceof Error ? error.message : String(error));
        }
      }, 0);
    } catch (error) {
      notifyError(error, { action: "start-ai-chat", fallback: "Couldn't start a new chat. Please try again." });
    } finally {
      isStartingNewSessionRef.current = false;
      setIsStartingNewSession(false);
    }
  };

  const selectHistoryChat = (chat: HistorySession) => {
    setIsDropdownOpen(false);
    const agent = chat.agentId ? sidebarChats?.agents.find((item) => item.id === chat.agentId) : undefined;
    if (agent && sidebarChats?.onSelectAgentSession) sidebarChats.onSelectAgentSession(agent, chat.id);
    else {
      sidebarChats?.onSelect({ kind: "ai" });
      if (!isFullScreenChat && chat.id !== resolvedSessionId && chatWindowControls) {
        if (chatWindowControls.focusOpenSessionWindow(chat.id)) return;
        if (chatWindowControls.atCapacity) {
          toast("Close a chat window to open another chat.");
          return;
        }
        if (chatWindowControls.openSessionWindow(chat.id)) return;
      }
      selectSession(chat.id);
    }
  };

  const handleDeleteSession = (sessionId: string) => {
    if (window.confirm("Delete this chat?")) {
      void deleteSession(sessionId);
    }
  };

  const deleteCurrentChat = async () => {
    setIsOverflowOpen(false);
    if (!resolvedSessionId) {
      notifyError(new Error("No chat selected yet. Please try again in a moment."), { action: "delete-ai-chat", fallback: "No chat selected yet. Please try again in a moment.", bucket: "user" });
      return;
    }
    try {
      await deleteSession(resolvedSessionId);
    } catch (error) {
      notifyError(error, { action: "delete-ai-chat", fallback: "Couldn't delete this chat. Please try again." });
    }
  };

  const togglePinChat = () => {
    setAiChatPinned(!aiChatPinned);
    if (!aiChatPinned) {
      if (keepAiChatClosed) setKeepAiChatClosed(false);
      setAiChatExplicitOpenAt(Date.now());
      setShowAiChatInterface(true);
      setAiChatAutoOpenSuppressed(false);
    }
    setIsOverflowOpen(false);
  };

  const toggleLegacyPinChat = () => {
    const nextPinned = !aiChatPinned;
    setAiChatPinned(nextPinned);
    if (nextPinned) {
      setAiChatExplicitOpenAt(Date.now());
      setShowAiChatInterface(true);
      setAiChatAutoOpenSuppressed(false);
    }
    setIsOverflowOpen(false);
  };

  const toggleKeepChatClosed = () => {
    const nextKeepClosed = !keepAiChatClosed;
    setKeepAiChatClosed(nextKeepClosed);
    setIsOverflowOpen(false);
    if (!nextKeepClosed) return;
    setAiChatPinned(false);
    if (!isFullScreenChat) {
      if (!isSidebarMode && !isMbl) minimizeChat();
      else togglePopover();
    }
  };

  const toggleFreeLayout = () => {
    toggleSidebarMode();
    setIsOverflowOpen(false);
  };

  const openFullScreenChat = () => {
    setIsOverflowOpen(false);
    router.push(buildFullScreenChatPath(`${window.location.pathname}${window.location.search}${window.location.hash}`));
  };

  const renameChat = () => {
    toggleRenameChatModal();
    setIsOverflowOpen(false);
  };

  const collapseChat = () => {
    if (!isSidebarMode && !isMbl) minimizeChat();
    else togglePopover();
  };

  return {
    isStartingNewSession, handleStartNewSession, selectHistoryChat, handleDeleteSession,
    deleteCurrentChat, togglePinChat, toggleLegacyPinChat, toggleKeepChatClosed,
    toggleFreeLayout, openFullScreenChat, renameChat, collapseChat,
  };
}

export function closeMenusOnOutsidePress(
  dropdownRef: { current: HTMLElement | null },
  overflowRef: { current: HTMLElement | null },
  setIsDropdownOpen: Setter<boolean>,
  setIsOverflowOpen: Setter<boolean>,
): () => void {
  const handleClickOutside = (event: MouseEvent) => {
    const target = event.target as Node;
    if (dropdownRef.current && !dropdownRef.current.contains(target)) setIsDropdownOpen(false);
    if (overflowRef.current && !overflowRef.current.contains(target)) setIsOverflowOpen(false);
  };
  document.addEventListener("mousedown", handleClickOutside);
  return () => document.removeEventListener("mousedown", handleClickOutside);
}

export function closeMenusOnEscapeKey(
  isOpen: boolean,
  agentViewId: string | null,
  setAgentViewId: Setter<string | null>,
  setIsDropdownOpen: Setter<boolean>,
  setIsOverflowOpen: Setter<boolean>,
): (() => void) | undefined {
  if (!isOpen) return undefined;
  const closeOnEscape = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (agentViewId) {
      setAgentViewId(null);
      return;
    }
    setIsDropdownOpen(false);
    setIsOverflowOpen(false);
  };
  document.addEventListener("keydown", closeOnEscape, true);
  return () => document.removeEventListener("keydown", closeOnEscape, true);
}
