import { HTPR_8032_PHONE_CHAT_FULLSCREEN_FLAG } from "@/lib/flags/definitions/htpr-8032-phone-chat-fullscreen";
import { HTPR_9302_PHONE_CHAT_DRAWER_FLAG } from "@/lib/flags/definitions/htpr-9302-phone-chat-drawer";
import { ChatScopeControl } from "./AI_Tiptap_Container";
import { AgentSidebarChatCommands } from "./AgentSidebarChatCommands";
import type { SidebarChatContext } from "@/app/agents/chat/agentChatTypes";
import type { HistorySession } from "./chatHeaderHelpers";
import {
  RECENT_AGENT_COUNT,
  applyKeepAiChatClosed,
  closeMenusOnEscapeKey,
  closeMenusOnOutsidePress,
  filterAgentsByQuery,
  getSessionUpdatedTime,
  partitionSessionsByRecency,
  resolveKeepAiChatClosed,
  resolveSidebarTitle,
  resolveTalkingAgentSessionTitle,
  useChatHeaderActions,
  visibleDropdownAgents,
} from "./chatHeaderHelpers";
import { useAiChatContext } from "@/lib/contexts/Multipages/AI_Agent/AI_Agent_Chat_Context";
import {
  Bot,
  type LucideIcon,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  History,
  Loader2,
  Maximize2,
  Minus,
  PanelRight,
  PanelRightClose,
  Pencil,
  PictureInPicture2,
  Pin,
  PinOff,
  Search,
  SquarePen,
  Trash2,
  X,
} from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useFlag } from "@/hooks/useFlag";
import { useAiChatOpenPreferences } from "@/hooks/General/useAiChatOpenPreferences";
import Tooltip from "../Common/Tooltip";
import { format } from "date-fns";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { MobileViewContext } from "@/lib/contexts/mobileContext";
import { MOBILE_TARGET } from "@/lib/configs/general.config";
import { cn } from "@/utils/undoActions/helperFuncs";
import { useDeviceContext } from "@/lib/contexts/deviceContext";
import { aiTaskWriterConfig } from "@/lib/configs/aiTaskWriter.config";
import { getMobileAiChatModelLabel } from "@/lib/aiModelOptions";
import { useRecoilState } from "@/lib/state";
import {
  aiChatAutoOpenSuppressedAtom,
  aiChatExplicitOpenAtAtom,
  aiChatPinnedAtom,
  keepAiChatClosedAtom,
  showAIChatInterfaceAtom,
} from "@/store";

function ActiveCheck({ className }: { className?: string }) {
  return <Check size={16} className={className} aria-hidden strokeWidth={1.75} />;
}

const MENU_ROW_CLASS = "flex h-[30px] w-full items-center gap-2 rounded-[4px] px-2 text-left text-content font-medium text-white-black transition-colors hover:bg-hover-active";


function MenuRow({ icon: Icon, label, onClick, checked }: { icon: LucideIcon; label: string; onClick: () => void; checked?: boolean }) {
  return (
    <button type="button" role={checked === undefined ? "menuitem" : "menuitemradio"} aria-checked={checked} className={MENU_ROW_CLASS} onClick={onClick}>
      <Icon size={16} className="shrink-0 text-icon-dark-gray" strokeWidth={1.75} />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {checked && <ActiveCheck className="shrink-0 text-white-black" />}
    </button>
  );
}

function ChatSessionRow({
  chat,
  isActive,
  isRunning,
  onSelect,
  compact = false,
  children,
}: {
  chat: HistorySession;
  isActive: boolean;
  isRunning: boolean;
  onSelect: () => void;
  compact?: boolean;
  children?: ReactNode;
}) {
  return (
    <li className={children ? "flex items-center" : undefined}>
      <button
        type="button"
        data-chat-session-id={chat.id}
        onClick={onSelect}
        className={cn("flex w-full items-center gap-2 px-3 py-2 text-left text-content text-white-black hover:bg-active-modal-element transition-colors", children && "min-w-0 flex-1", compact && "h-[30px] rounded-[4px] px-2 py-0", compact && isActive && "bg-active-modal-element")}
      >
        <span className="min-w-0 flex-1 truncate font-normal">
          {chat.title}
        </span>
        {chat.agentName && <span className="max-w-24 truncate text-micro text-icon-dark-gray">{chat.agentName}</span>}
        {isRunning && <Loader2 size={16} className="shrink-0 animate-spin" role="status" aria-label="Chat running" />}
        {isActive && !compact && <ActiveCheck className="shrink-0 text-white-black" />}
      </button>
      {children}
    </li>
  );
}

export const ChatHeader = ({ sidebarChats, windowDrag = false, allowDocking = !windowDrag }: { sidebarChats?: SidebarChatContext; windowDrag?: boolean; allowDocking?: boolean } = {}) => {
  const [agentsOpen, setAgentsOpen] = useState(false);
  const agentButtonRef = useRef<HTMLButtonElement>(null);
  const closeAgents = useCallback(() => setAgentsOpen(false), []);
  const [conversationsOpen, setConversationsOpen] = useState(false);
  const titleRef = useRef<HTMLButtonElement>(null);
  const closeConversations = useCallback(() => setConversationsOpen(false), []);
  const aiSessionActionsAvailable = !sidebarChats || sidebarChats.target.kind === "ai";
  useEffect(() => { setConversationsOpen(false); setAgentsOpen(false); }, [sidebarChats?.projectId]);
  const searchParams = useSearchParams();
  const openFromLink = searchParams?.get("agentSidebar");
  useEffect(() => {
    if (!sidebarChats) return;
    const open = () => setConversationsOpen(true);
    if (openFromLink && !searchParams?.get("sidebarAgent")) open();
    window.addEventListener("ht-agent-sidebar-open", open);
    return () => window.removeEventListener("ht-agent-sidebar-open", open);
  }, [!!sidebarChats, openFromLink]);
  const router = useRouter();
  const pathname = usePathname();
  const isFullScreenChat = pathname?.startsWith("/chat") ?? false;
  const chatCleanup = !isFullScreenChat;
  const phoneChatFullscreen = useFlag(HTPR_8032_PHONE_CHAT_FULLSCREEN_FLAG);
  const headerMenus = useFlag("htpr-8956-ai-chat-header-menus");
  const quietTicketOpen = pathname?.startsWith("/detail/");
  const {
    togglePopover,
    minimizeChat,
    toggleSidebarMode,
    isSidebarMode,
    sessions, historySessions, hasMoreSessions, isLoadingMoreSessions, pagingError, loadMoreSessions, refreshHistorySessions,
    currentSession,
    runningSessionIds,
    isSessionPending,
    startNewSession,
    selectSession,
    toggleRenameChatModal,
    deleteSession,
    editor,
    currentAiOption,
    chatWindows: chatWindowControls,
  } = useAiChatContext();
  const sidebarTitle = resolveSidebarTitle(sidebarChats, currentSession?.title);
  const runningIndicator = sidebarChats?.target.kind !== "external-agent" && currentSession && runningSessionIds.includes(currentSession.id)
    ? <Loader2 size={16} className="shrink-0 animate-spin" role="status" aria-label="Chat running" />
    : null;
  const isMbl = useContext(MobileViewContext);
  const phonePastChatDrawerEnabled = useFlag(HTPR_9302_PHONE_CHAT_DRAWER_FLAG);
  const isApple = useDeviceContext();
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [isOverflowOpen, setIsOverflowOpen] = useState(false);
  const [aiChatPinned, setAiChatPinned] = useRecoilState(aiChatPinnedAtom);
  const [keepAiChatClosedLegacy, setKeepAiChatClosedLegacy] = useRecoilState(keepAiChatClosedAtom);
  const openPrefs = useAiChatOpenPreferences();
  const keepAiChatClosed = resolveKeepAiChatClosed(openPrefs, keepAiChatClosedLegacy);
  const setKeepAiChatClosed = (closed: boolean) => applyKeepAiChatClosed(closed, openPrefs, setKeepAiChatClosedLegacy);
  const [historyQuery, setHistoryQuery] = useState("");
  const [agentViewId, setAgentViewId] = useState<string | null>(null);
  const [showAllAgents, setShowAllAgents] = useState(false);
  const [agentOptionIndex, setAgentOptionIndex] = useState(-1);
  const agentViewRef = useRef<HTMLDivElement>(null);
  const agentsInDropdown = headerMenus && !isMbl && !!sidebarChats;
  const [historyMaxHeight, setHistoryMaxHeight] = useState<number | undefined>(undefined);
  const headerRef = useRef<HTMLDivElement>(null);
  const [, setAiChatExplicitOpenAt] = useRecoilState(aiChatExplicitOpenAtAtom);
  const [, setShowAiChatInterface] = useRecoilState(showAIChatInterfaceAtom);
  const [, setAiChatAutoOpenSuppressed] = useRecoilState(
    aiChatAutoOpenSuppressedAtom
  );
  const dropdownRef = useRef<HTMLDivElement>(null);
  const overflowRef = useRef<HTMLDivElement>(null);
  const historyEndRef = useRef<HTMLDivElement>(null);
  const historyTriggerRef = useRef<HTMLButtonElement>(null), wasPastChatDrawerOpen = useRef(false);
  const pastChatDrawerOpen = phonePastChatDrawerEnabled && isMbl && isDropdownOpen;
  useEffect(() => {
    if (pastChatDrawerOpen) wasPastChatDrawerOpen.current = true;
    else if (wasPastChatDrawerOpen.current) { wasPastChatDrawerOpen.current = false; historyTriggerRef.current?.focus(); }
  }, [pastChatDrawerOpen]);
  useEffect(() => {
    const chatHeight = headerRef.current?.parentElement?.clientHeight;
    setHistoryMaxHeight(isDropdownOpen && chatHeight ? Math.round(chatHeight * 0.75) : undefined);
    if (!isDropdownOpen) { setHistoryQuery(""); setAgentViewId(null); setShowAllAgents(false); setAgentOptionIndex(-1); }
  }, [isDropdownOpen]);
  useEffect(() => { setAgentOptionIndex(-1); }, [historyQuery, showAllAgents]);
  useEffect(() => {
    if (agentViewId) agentViewRef.current?.focus({ preventScroll: true });
  }, [agentViewId]);
  useEffect(() => {
    if (isDropdownOpen) {
      void refreshHistorySessions();
    }
  }, [isDropdownOpen, refreshHistorySessions]);
  useEffect(() => {
    if ((!isDropdownOpen) || !hasMoreSessions || isLoadingMoreSessions || pagingError || !historyEndRef.current) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void loadMoreSessions();
    }, { root: historyEndRef.current.parentElement });
    observer.observe(historyEndRef.current);
    return () => observer.disconnect();
  }, [isDropdownOpen, hasMoreSessions, isLoadingMoreSessions, pagingError, loadMoreSessions]);

  const filterAgentSessions = Boolean(sidebarChats);
  const { today, previous7Days, older } = useMemo(() => {
    const query = headerMenus ? historyQuery.trim().toLowerCase() : "";
    const matchesQuery = (session: HistorySession) => !query || `${session.title ?? ""} ${session.agentName ?? ""}`.toLowerCase().includes(query);
    const personal = ((historySessions) ?? []).filter((session) => !filterAgentSessions || !session.agentId).filter(matchesQuery);
    const agentChats: HistorySession[] = (sidebarChats?.agents ?? []).flatMap((agent) =>
      (agent.sessions ?? []).map((session) => ({ ...session, agentId: agent.id, agentName: agent.displayName }))).filter(matchesQuery);
    return partitionSessionsByRecency([...personal, ...agentChats].sort((a, b) => getSessionUpdatedTime(b) - getSessionUpdatedTime(a)), headerMenus);
  }, [historySessions, filterAgentSessions, sidebarChats?.agents, headerMenus, historyQuery]);

  const talkingAgent = agentsInDropdown && sidebarChats?.target.kind !== "ai" ? sidebarChats?.target.agent : undefined;
  const talkingAgentSessionId = sidebarChats?.target.kind === "native-agent" ? currentSession?.id : talkingAgent?.sessionId;
  const talkingAgentSessionTitle = resolveTalkingAgentSessionTitle(sidebarChats, talkingAgent, talkingAgentSessionId);

  const resolvedSessionId = sidebarChats?.target.kind === "external-agent" ? sidebarChats.target.agent.sessionId : currentSession?.id;

  useEffect(() => closeMenusOnOutsidePress(dropdownRef, overflowRef, setIsDropdownOpen, setIsOverflowOpen), []);

  useEffect(() => closeMenusOnEscapeKey(isDropdownOpen || isOverflowOpen, agentViewId, setAgentViewId, setIsDropdownOpen, setIsOverflowOpen), [isDropdownOpen, isOverflowOpen, agentViewId]);

  const {
    isStartingNewSession, handleStartNewSession, handleDeleteSession, selectHistoryChat, deleteCurrentChat,
    togglePinChat, toggleLegacyPinChat, toggleKeepChatClosed, toggleFreeLayout, openFullScreenChat, renameChat, collapseChat,
  } = useChatHeaderActions({ setIsDropdownOpen, setIsOverflowOpen, setAiChatPinned, setKeepAiChatClosed, setAiChatExplicitOpenAt, setShowAiChatInterface, setAiChatAutoOpenSuppressed, sidebarChats, resolvedSessionId, chatWindowControls, editor, isFullScreenChat, isMbl, isSidebarMode, aiChatPinned, keepAiChatClosed, router, startNewSession, selectSession, deleteSession, togglePopover, minimizeChat, toggleSidebarMode, toggleRenameChatModal });

  const renderSessionMenu = (alignmentClass: string) => {
    if (!isDropdownOpen) return null;
    const sessionRows = (chats: HistorySession[]) => {
      const rows: ReactNode[] = [];
      for (const chat of chats) {
        rows.push(
          <ChatSessionRow
            key={chat.id}
            chat={chat}
            isActive={chat.id === resolvedSessionId}
            isRunning={runningSessionIds.includes(chat.id)}
            compact={headerMenus}
            onSelect={() => selectHistoryChat(chat)}
          >
            {isMbl && !(sidebarChats && chat.agentId) && (
              <button
                type="button"
                aria-label="Delete chat"
                onClick={() => handleDeleteSession(chat.id)}
                className={cn(MOBILE_TARGET, chatCleanup ? "rounded-[4px]" : "rounded", "p-1 text-icon-dark-gray transition-colors hover:bg-hover-active hover:text-white-black")}
              >
                <Trash2 size={16} strokeWidth={1.75} />
              </button>
            )}
          </ChatSessionRow>
        );
      }
      return rows;
    };
    const agentView = agentsInDropdown ? sidebarChats?.agents.find((agent) => agent.id === agentViewId) : undefined;
    const dropdownAgents = agentsInDropdown && !agentView ? visibleDropdownAgents(sidebarChats?.agents ?? [], historyQuery, showAllAgents) : [];
    const matchingAgentCount = agentsInDropdown ? filterAgentsByQuery(sidebarChats?.agents ?? [], historyQuery).length : 0;
    const totalAgentCount = sidebarChats?.agents.length ?? 0;
    const startAgentSession = () => {
      if (!agentView) return;
      setIsDropdownOpen(false);
      sidebarChats?.onStartAgentSession?.(agentView);
    };
    const menu = (
      <div
        id="ai-chat-session-history" role={phonePastChatDrawerEnabled && isMbl ? "dialog" : undefined} aria-modal={phonePastChatDrawerEnabled && isMbl ? true : undefined} aria-label={phonePastChatDrawerEnabled && isMbl ? "Past chats" : undefined}
        className={cn("overflow-y-auto bg-modalBackground scrollbar-none z-popup", phonePastChatDrawerEnabled && isMbl
          ? "fixed inset-y-0 left-0 flex h-full w-[min(20rem,85vw)] flex-col pt-[max(0.25rem,env(safe-area-inset-top))] pr-1 pb-[max(0.25rem,env(safe-area-inset-bottom))] pl-[max(0.25rem,env(safe-area-inset-left))] shadow-[0_8px_30px_rgba(0,0,0,0.45)]"
          : cn("absolute mt-2 w-64 max-w-[calc(100vw-1rem)]", headerMenus ? "max-h-[75svh] rounded-[4px] p-1 shadow-[0_8px_30px_rgba(0,0,0,0.45)]" : "max-h-[min(60svh,15rem)] rounded-md shadow-lg", alignmentClass))}
        style={!(phonePastChatDrawerEnabled && isMbl) && headerMenus && historyMaxHeight ? { maxHeight: historyMaxHeight } : undefined}
        onScroll={(event) => {
          const menu = event.currentTarget;
          if ((hasMoreSessions) && !isLoadingMoreSessions && menu.scrollTop + menu.clientHeight >= menu.scrollHeight - 40) {
            void loadMoreSessions();
          }
        }}
        onKeyDown={(event) => {
          if (agentViewId || (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Enter")) return;
          const options = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-testid="ai-chat-agents-section"] button')];
          if (!options.length) return;
          if (event.key === "Enter") {
            if (agentOptionIndex < 0) return;
            event.preventDefault();
            options[Math.min(agentOptionIndex, options.length - 1)]?.click();
            return;
          }
          event.preventDefault();
          const next = Math.max(0, Math.min(options.length - 1, (agentOptionIndex < 0 ? -1 : agentOptionIndex) + (event.key === "ArrowDown" ? 1 : -1)));
          setAgentOptionIndex(next);
          options[next]?.scrollIntoView?.({ block: "nearest" });
        }}
      >
        {phonePastChatDrawerEnabled && isMbl && <div className="flex justify-end px-1 pt-1"><button type="button" aria-label="Close past chats" onClick={() => setIsDropdownOpen(false)} className="flex h-11 w-11 touch-manipulation items-center justify-center rounded-[4px] text-icon-dark-gray transition-colors hover:bg-hover-active hover:text-white-black"><X size={16} strokeWidth={1.75} aria-hidden /></button></div>}
        {agentView && sidebarChats && (
          <div
            ref={agentViewRef}
            tabIndex={-1}
            data-testid="ai-chat-agent-view"
            className="outline-none"
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft") {
                event.preventDefault();
                setAgentViewId(null);
              }
              if (event.key === "Enter" && event.target === event.currentTarget) {
                event.preventDefault();
                startAgentSession();
              }
            }}
          >
            <button type="button" className={cn(MENU_ROW_CLASS, "font-semibold")} aria-label="Back to all chats" onClick={() => setAgentViewId(null)}>
              <ChevronLeft size={16} className="shrink-0 text-icon-dark-gray" strokeWidth={1.75} aria-hidden />
              <Bot size={16} className="shrink-0 text-icon-dark-gray" strokeWidth={1.75} aria-hidden />
              <span className="min-w-0 flex-1 truncate">{agentView.displayName}</span>
            </button>
            <button type="button" className={MENU_ROW_CLASS} onClick={startAgentSession}>
              <SquarePen size={16} className="shrink-0 text-icon-dark-gray" strokeWidth={1.75} aria-hidden />
              <span className="min-w-0 flex-1 truncate">New session</span>
              <kbd className="text-micro text-icon-dark-gray">Enter</kbd>
            </button>
            {(agentView.sessions ?? []).length > 0 && <div className="px-2 pb-1 pt-2 text-micro font-medium text-icon-dark-gray">Past sessions</div>}
            <ul>
              {sessionRows((agentView.sessions ?? []).map((session) => ({ ...session, agentId: agentView.id })))}
            </ul>
            {agentView.hasMoreSessions && (
              <button type="button" className={cn(MENU_ROW_CLASS, "text-icon-dark-gray")} onClick={() => sidebarChats.onLoadMoreAgentSessions?.(agentView)}>
                Show more
              </button>
            )}
          </div>
        )}
        {headerMenus && !agentView && (
          <div className="sticky top-0 z-10 -mx-1 -mt-1 bg-modalBackground px-1 pb-1 pt-1">
            <label className="flex h-[30px] items-center gap-2 rounded-[4px] bg-ai-tiptap px-2">
              <Search strokeWidth={1.75} size={13} className="shrink-0 text-text-light-gray" aria-hidden />
              <input autoFocus type="text" value={historyQuery} onChange={(event) => setHistoryQuery(event.target.value)} placeholder="Search chats" aria-label="Search chats"
                className="min-w-0 flex-1 bg-transparent text-content text-white-black outline-none placeholder:text-text-light-gray" />
            </label>
          </div>
        )}
        {!agentView && dropdownAgents.length > 0 && (
          <div className="pt-1" data-testid="ai-chat-agents-section">
            <div className="px-2 pb-1 pt-1 text-micro font-medium text-icon-dark-gray">Agents</div>
            <ul className="pb-1">
              {dropdownAgents.map((agent, index) => (
                <li key={agent.id}>
                  <button type="button" data-agent-id={agent.id} aria-selected={agentOptionIndex === index} className={cn(MENU_ROW_CLASS, agentOptionIndex === index && "bg-active-modal-element")} onMouseEnter={() => setAgentOptionIndex(index)} onClick={() => setAgentViewId(agent.id)}>
                    <Bot size={16} className="shrink-0 text-icon-dark-gray" strokeWidth={1.75} aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{agent.displayName}</span>
                    <ChevronRight size={16} className="shrink-0 text-icon-dark-gray" strokeWidth={1.75} aria-hidden />
                  </button>
                </li>
              ))}
              {!historyQuery.trim() && totalAgentCount > RECENT_AGENT_COUNT && (
                <li>
                  <button type="button" aria-expanded={showAllAgents} aria-selected={agentOptionIndex === dropdownAgents.length} className={cn(MENU_ROW_CLASS, "text-icon-dark-gray", agentOptionIndex === dropdownAgents.length && "bg-active-modal-element")} onMouseEnter={() => setAgentOptionIndex(dropdownAgents.length)} onClick={() => setShowAllAgents((open) => !open)}>
                    <span className="min-w-0 flex-1 truncate">{showAllAgents ? "Fewer agents" : `All ${totalAgentCount} agents`}</span>
                  </button>
                </li>
              )}
            </ul>
          </div>
        )}
        {!agentView && pagingError && (
          <p role="alert" className="px-3 py-2 text-content">
            Couldn’t load older chats. Scroll to try again.
          </p>
        )}
        {!agentView && today.length > 0 && (
          <div className="pt-1">
            <div className="px-2 pb-1 pt-1 text-micro font-medium text-icon-dark-gray">Today</div>
            <ul className="pb-1">{sessionRows(today)}</ul>
          </div>
        )}
        {!agentView && previous7Days.length > 0 && (
          <div className="pt-1">
            <div className={cn("px-3 pb-1 pt-1 text-micro font-medium text-icon-dark-gray", headerMenus && "px-2")}>
              Previous 7 days
            </div>
            <ul className="pb-1">
              {sessionRows(previous7Days)}
            </ul>
          </div>
        )}
        {!headerMenus && previous7Days.length > 0 && older.length > 0 && (
          <div className="mx-2 h-px bg-gray-600/60" role="separator" />
        )}
        {!agentView && older.length > 0 && (
          <div className="pb-1">
            <div className={cn("px-3 pb-1 pt-2 text-micro font-medium text-icon-dark-gray", headerMenus && "px-2")}>
              Older
            </div>
            <ul>
              {sessionRows(older)}
            </ul>
          </div>
        )}
        {!agentView && sidebarChats?.agents.some((agent) => agent.hasMoreSessions) && (
          <button type="button" className="w-full px-3 py-2 text-left text-content text-icon-dark-gray hover:bg-active-modal-element"
            onClick={() => sidebarChats.agents.filter((agent) => agent.hasMoreSessions).forEach((agent) => sidebarChats.onLoadMoreAgentSessions?.(agent))}>
            Show older agent sessions
          </button>
        )}
        {!agentView && headerMenus && historyQuery.trim() && !today.length && !previous7Days.length && !older.length && !matchingAgentCount && (
          <p className="px-2 py-2 text-content text-icon-dark-gray">No chats found</p>
        )}
        {!agentView && hasMoreSessions && <div ref={historyEndRef} className="h-1" aria-hidden />}
      </div>
    );
    return phonePastChatDrawerEnabled && isMbl ? <><div aria-hidden="true" className="fixed inset-0 z-popup bg-black/40" onPointerDown={() => setIsDropdownOpen(false)} />{menu}</> : menu;
  };

  const historyButton = (
    <button type="button" ref={historyTriggerRef} onMouseDown={sidebarChats ? (event) => event.stopPropagation() : undefined}
      onClick={() => { if (sidebarChats) { closeConversations(); closeAgents(); setIsOverflowOpen(false); } setIsDropdownOpen((open) => !open); }}
      aria-label="Chat history" aria-controls="ai-chat-session-history" aria-expanded={isDropdownOpen}
      className={isMbl
        ? `flex h-11 w-11 touch-manipulation items-center justify-center ${chatCleanup ? "rounded-[4px]" : "rounded-full [.ht-square-corners_&]:rounded-[4px]"} text-icon-dark-gray hover:bg-hover-active hover:text-white-black`
        : "text-icon-dark-gray hover:text-white-black"}>
      <History size={isMbl ? 20 : 16} strokeWidth={1.75} />
    </button>
  );

  const agentsButton = !agentsInDropdown && sidebarChats ? (
    <div className="relative shrink-0">
      <button ref={agentButtonRef} type="button" aria-label="Agent sessions" aria-expanded={agentsOpen}
        aria-controls="agent-sidebar-agents"
        onClick={() => {
          setIsDropdownOpen(false);
          closeConversations();
          setAgentsOpen((open) => !open);
        }}
        className={isMbl ? `flex h-11 w-11 touch-manipulation items-center justify-center ${chatCleanup ? "rounded-[4px]" : "rounded-full [.ht-square-corners_&]:rounded-[4px]"} text-icon-dark-gray hover:bg-hover-active hover:text-white-black` : "block text-icon-dark-gray hover:text-white-black"}>
        <Bot size={isMbl ? 20 : 16} strokeWidth={1.75} />
      </button>
    </div>
  ) : null;

  if (isMbl) {
    return (
      <>
      <div
        data-ai-chat-mobile-header
        className={phoneChatFullscreen
          ? "z-sticky flex h-11 shrink-0 items-center gap-1 px-2 text-white-black"
          : "z-10 flex min-h-[68px] items-center gap-1 px-2 py-2 text-white-black"}
      >
        <button
          type="button"
          onClick={togglePopover}
          aria-label="Close AI chat"
          className={`flex h-11 w-11 shrink-0 touch-manipulation items-center justify-center ${chatCleanup ? "rounded-[4px]" : "rounded-full [.ht-square-corners_&]:rounded-[4px]"} text-icon-dark-gray hover:bg-hover-active hover:text-white-black`}
        >
          <ChevronDown size={22} strokeWidth={1.75} />
        </button>
        <div className="min-w-0 flex-1">
          {sidebarChats ? (
            <div className="relative">
              <button ref={titleRef} type="button" aria-label="Switch conversation" aria-expanded={conversationsOpen}
                aria-controls="agent-sidebar-conversations" onClick={() => { closeAgents(); setIsDropdownOpen(false); setConversationsOpen((open) => !open); }}
                className={cn(MOBILE_TARGET, chatCleanup && "rounded-[4px]", "max-w-full gap-1 truncate px-2 text-modalSmall font-semibold leading-5")}>
                <span className="truncate">{sidebarTitle}</span>{runningIndicator}<ChevronDown size={18} aria-hidden />
              </button>
              {conversationsOpen && <AgentSidebarChatCommands context={sidebarChats} anchorRef={titleRef} onClose={closeConversations} />}
              {agentsOpen && <AgentSidebarChatCommands context={sidebarChats} anchorRef={agentButtonRef} onClose={closeAgents} agentsOnly />}
            </div>
          ) : (
          <div
            className="flex items-center gap-1 truncate px-2 text-modalSmall font-semibold leading-5"
            title={currentSession?.title ?? undefined}
          >
            <span className="truncate">{currentSession?.title ?? "AI Chat"}</span>
            {runningIndicator}
          </div>
          )}
          {(!sidebarChats || sidebarChats.target.kind === "ai") && !phoneChatFullscreen && <div
            data-ai-chat-mobile-model-label
            className="flex min-h-6 items-center gap-1 px-2 text-dense text-text-light-gray"
          >
            <span className="truncate">
              {getMobileAiChatModelLabel(currentAiOption)}
            </span>
            <ChevronDown size={14} strokeWidth={1.75} aria-hidden />
          </div>}
        </div>
        {agentsButton}
        <div className="relative shrink-0" ref={dropdownRef}>
          {historyButton}
          {renderSessionMenu("right-0")}
        </div>
        <button
          type="button"
          onClick={handleStartNewSession}
          disabled={isStartingNewSession}
          aria-label="New chat"
          className={`flex h-11 w-11 shrink-0 touch-manipulation items-center justify-center ${chatCleanup ? "rounded-[4px]" : "rounded-full [.ht-square-corners_&]:rounded-[4px]"} text-icon-dark-gray hover:bg-hover-active hover:text-white-black disabled:cursor-wait disabled:opacity-50`}
        >
          <SquarePen size={20} strokeWidth={1.75} />
        </button>
      </div>
      {phoneChatFullscreen && !pathname?.startsWith("/chat") && (!sidebarChats || sidebarChats.target.kind === "ai") && (
        <div className="flex shrink-0 items-center justify-end px-2 pb-1 text-white-black">
          <ChatScopeControl
            mobile
            compact
            ticketScopeEnabled={true}
            onRestoreFocus={() => editor?.commands.focus("end")}
          />
        </div>
      )}
      </>
    );
  }

  return (
    <div
      ref={headerRef}
      data-chat-window-drag={windowDrag ? "" : undefined}
      className={cn(
        "z-10 text-content px-2 gap-4 flex items-center justify-between text-white-black",
        !headerMenus && "font-bold",
        isSidebarMode ? "h-[48px] pt-4 pb-0" : "py-2"
      )}
    >
      <div className="relative min-w-0 flex-1" ref={dropdownRef}>
        <button
          type="button"
          ref={titleRef}
          title={sidebarTitle ?? currentSession?.title ?? undefined}
          aria-label={sidebarChats ? (headerMenus ? "Chat history" : "Switch conversation") : undefined}
          aria-expanded={sidebarChats && !headerMenus ? conversationsOpen : isDropdownOpen}
          aria-controls={sidebarChats && !headerMenus ? "agent-sidebar-conversations" : "ai-chat-session-history"}
          onClick={() => {
            if (sidebarChats && !headerMenus) { closeAgents(); setIsDropdownOpen(false); setConversationsOpen((open) => !open); }
            else {
              if (sidebarChats) { closeConversations(); closeAgents(); }
              setIsOverflowOpen(false);
              setIsDropdownOpen((prev) => !prev);
            }
          }}
          className={cn(
            "flex min-w-0 max-w-full items-center gap-1 transition-colors px-1 py-0.5",
            chatCleanup ? "rounded-[4px]" : "rounded",
            headerMenus ? "bg-ai-tiptap px-2 py-1 rounded-[4px] hover:bg-active-modal-element" : "hover:bg-active-modal-element",
            headerMenus && isDropdownOpen && "bg-active-modal-element"
          )}
        >
          {talkingAgent && <Bot size={16} className="shrink-0 text-icon-dark-gray" strokeWidth={1.75} aria-hidden />}
          <span className="min-w-0 truncate font-medium">
            {sidebarTitle ?? currentSession?.title ?? (isSessionPending && !quietTicketOpen ? "Loading..." : "AI Chat")}
          </span>
          {talkingAgentSessionTitle && <span className="min-w-0 truncate text-icon-dark-gray" data-testid="ai-chat-agent-session-title">{talkingAgentSessionTitle}</span>}
          {runningIndicator}
          <span
            style={{
              width: 18,
              height: 18,
              minWidth: 18,
              minHeight: 18,
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <ChevronDown
              size={18}
              className={cn("text-icon-dark-gray transition-transform", (sidebarChats && !headerMenus ? conversationsOpen : isDropdownOpen) && "rotate-180")}
              strokeWidth={1.75}
            />
          </span>
        </button>

        {sidebarChats && conversationsOpen && <AgentSidebarChatCommands context={sidebarChats} anchorRef={headerMenus ? agentButtonRef : titleRef} onClose={closeConversations} />}
        {sidebarChats && agentsOpen && <AgentSidebarChatCommands context={sidebarChats} anchorRef={agentButtonRef} onClose={closeAgents} agentsOnly />}
        {renderSessionMenu("left-0")}
      </div>

      <div className="flex shrink-0 items-center space-x-2">
        {agentsButton}
        {sidebarChats && !headerMenus && historyButton}
        <button
          onClick={handleStartNewSession}
          disabled={isStartingNewSession}
          className="text-icon-dark-gray hover:text-white-black relative group disabled:cursor-wait disabled:opacity-50"
        >
          <SquarePen size={16} strokeWidth={1.75} />
          <Tooltip
            {...(aiTaskWriterConfig.shortcutsAndTooltips.ai_chat.new_chat_button(
              isApple
            ))}
          />
        </button>
        <div className="relative place-items-center" ref={overflowRef}>
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={isOverflowOpen}
            onClick={() => setIsOverflowOpen((prev) => !prev)}
            className="block text-icon-dark-gray hover:text-white-black relative group"
          >
            <Ellipsis size={16} strokeWidth={1.75} />
          </button>

          {isOverflowOpen && (
            <div
              role="menu"
              className={cn("absolute right-0 z-20", headerMenus ? "mt-1 w-[184px] rounded-[4px] bg-modalBackground p-1 shadow-[0_8px_30px_rgba(0,0,0,0.45)]" : "mt-1 w-40 overflow-hidden rounded-md bg-modalBackground shadow-lg")}
            >
              {headerMenus ? (
                <>
                  <MenuRow
                    icon={Pin}
                    label="Pin chat open"
                    checked={aiChatPinned}
                    onClick={togglePinChat}
                  />
                  {(
                    <MenuRow
                      icon={PanelRightClose}
                      label="Keep chat closed"
                      checked={keepAiChatClosed}
                      onClick={toggleKeepChatClosed}
                    />
                  )}
                  {!isMbl && aiSessionActionsAvailable && allowDocking && (
                    <MenuRow
                      icon={isSidebarMode ? PictureInPicture2 : PanelRight}
                      label={isSidebarMode ? "Floating window" : "Sidebar"}
                      onClick={toggleFreeLayout}
                    />
                  )}
                  {!isMbl && aiSessionActionsAvailable && (
                    <MenuRow
                      icon={Maximize2}
                      label="Full screen"
                      onClick={openFullScreenChat}
                    />
                  )}
                  {aiSessionActionsAvailable && (
                    <MenuRow
                      icon={Pencil}
                      label="Rename chat"
                      onClick={renameChat}
                    />
                  )}
                  {aiSessionActionsAvailable && (
                    <MenuRow
                      icon={Trash2}
                      label="Delete chat"
                      onClick={deleteCurrentChat}
                    />
                  )}
                  {currentSession && aiSessionActionsAvailable && (
                    <>
                      <div className="mx-1 my-1 border-t border-border-light-gray-thin" role="separator" />
                      <div className="px-2 py-1 text-micro text-icon-dark-gray">
                        Created {format(new Date(currentSession.createdAt), "d MMM")}
                      </div>
                    </>
                  )}
                </>
              ) : (
                <>
              <button
                type="button"
                role="menuitem"
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-content text-white-black hover:bg-active-modal-element transition-colors"
                onClick={toggleLegacyPinChat}
              >
                {aiChatPinned ? (
                  <PinOff size={14} className="shrink-0" strokeWidth={1.75} />
                ) : (
                  <Pin size={14} className="shrink-0" strokeWidth={1.75} />
                )}
                <span>{aiChatPinned ? "Unpin AI chat" : "Pin AI chat open"}</span>
              </button>
              {!isMbl && aiSessionActionsAvailable && allowDocking && (
                <button
                  type="button"
                  role="menuitem"
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-content text-white-black hover:bg-active-modal-element transition-colors"
                  onClick={toggleFreeLayout}
                >
                  {!isSidebarMode ? (
                    <PanelRight
                      size={14}
                      className="shrink-0"
                      strokeWidth={1.75}
                    />
                  ) : (
                    <PictureInPicture2
                      size={14}
                      className="shrink-0"
                      strokeWidth={1.75}
                    />
                  )}
                  <span>
                    {
                      aiTaskWriterConfig.shortcutsAndTooltips.ai_chat.toggle_sidebar_button(
                        isSidebarMode
                      ).text
                    }
                  </span>
                </button>
              )}
              {!isMbl && aiSessionActionsAvailable && (
                <button
                  type="button"
                  role="menuitem"
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-content text-white-black hover:bg-active-modal-element transition-colors"
                  onClick={openFullScreenChat}
                >
                  <Maximize2 size={14} className="shrink-0" strokeWidth={1.75} />
                  <span>Open full screen</span>
                </button>
              )}
              {aiSessionActionsAvailable && <button
                type="button"
                role="menuitem"
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-content text-white-black hover:bg-active-modal-element transition-colors"
                onClick={renameChat}
              >
                <Pencil size={14} className="shrink-0" strokeWidth={1.75} />
                <span>
                  {
                    aiTaskWriterConfig.shortcutsAndTooltips.ai_chat
                      .rename_chat_button.text
                  }
                </span>
              </button>}
              {aiSessionActionsAvailable && <button
                type="button"
                role="menuitem"
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-content text-white-black hover:bg-active-modal-element transition-colors"
                onClick={deleteCurrentChat}
              >
                <Trash2 size={14} className="shrink-0" strokeWidth={1.75} />
                <span>
                  {
                    aiTaskWriterConfig.shortcutsAndTooltips.ai_chat
                      .delete_chat_button.text
                  }
                </span>
              </button>}

              {currentSession && aiSessionActionsAvailable && (
                <>
                  <div className="mx-2 h-px bg-gray-600/60" role="separator" />
                  <div className="px-3 py-2 text-micro text-icon-dark-gray">
                    Created{" "}
                    {format(new Date(currentSession.createdAt), "MMM d, yyyy")}
                  </div>
                </>
              )}
                </>
              )}
            </div>
          )}
        </div>
        <button
          onClick={collapseChat}
          aria-label={isMbl || sidebarChats ? "Close AI chat" : undefined}
          className="text-icon-dark-gray hover:text-white-black relative group"
        >
          {isSidebarMode && !isMbl ? (
            <ChevronRight size={16} strokeWidth={1.75} />
          ) : isMbl ? (
            <X size={18} strokeWidth={1.75} />
          ) : (
            <Minus size={16} strokeWidth={1.75} />
          )}

          <Tooltip
            {...aiTaskWriterConfig.shortcutsAndTooltips.ai_chat.minimize_button(
              isApple
            )}
          />
        </button>
      </div>
    </div>
  );
};
