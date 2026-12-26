"use client";

import { useChatShortcuts } from "@/hooks/MultiPages/AIChat/useChatShortcuts";
import { chatShortcutHint } from "@/lib/aiChat/chatShortcuts";
import OptionPickerModal from "@/components/Modals/OptionPicker";
import { HTPR_7766_CHAT_SHORTCUTS_FLAG } from "@/lib/flags/definitions/htpr-7766-chat-shortcuts";
import { HTPR_9302_PHONE_CHAT_DRAWER_FLAG } from "@/lib/flags/definitions/htpr-9302-phone-chat-drawer";
import { AI_Tiptap_Container } from "@/components/AI_CHAT/AI_Tiptap_Container";
import { MessageList } from "@/components/AI_CHAT/MessageList";
import { WelcomeScreen } from "@/components/AI_CHAT/WelcomeScreen";
import { useGetAllTeamsMinimal } from "@/hooks/MultiPages/useGetAllTeamsMinimal";
import { useFlag } from "@/hooks/useFlag";
import { useAiChatContext, type ChatContextType } from "@/lib/contexts/Multipages/AI_Agent/AI_Agent_Chat_Context";
import { MobileViewContext } from "@/lib/contexts/mobileContext";
import {
  buildFullScreenChatPath,
  FULL_SCREEN_CHAT_RETURN_PARAM,
  resolveFullScreenChatReturnPath,
} from "@/lib/aiChatDisplayMode";
import { nextCollapsedRailSections, railCollapsedSections } from "@/lib/aiChat/railSectionFold";
import { useRecoilState, useRecoilValue } from "@/lib/state";
import { IProject, ITeam } from "@/models/model";
import {
  aiChatCollapsedRailSectionsAtom,
  aiChatExplicitOpenAtAtom,
  aiChatPinnedSessionIdsAtom,
  currentUserAtom,
  fullScreenChatRailWidthAtom,
  fullScreenChatScopeAtom,
  recentChatBoardIdsAtom,
} from "@/store";
import { sortBoardsByRecent } from "@/utils/aiChat/sortBoardsByRecent";
import { cn } from "@/utils/undoActions/helperFuncs";
import formatDateDifference from "@/utils/generateTime";
import {
  Check,
  ChevronDown,
  History,
  Minimize2,
  Pin,
  Search,
  SquarePen,
  Trash2,
  X,
} from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useContext, useEffect, useMemo, useRef, useState } from "react";

import {
  FULL_SCREEN_CHAT_RAIL_MIN_PX,
  FULL_SCREEN_CHAT_RAIL_MAX_PX,
  clampFullScreenChatRailWidth,
  projectLabel,
  focusChatComposer,
  getChatRailSessions,
  type HistorySession,
  type FullScreenChatScope,
} from "./chatRailHelpers";

type ChatProps = {
  initialSessionId?: string;
};

function FullScreenChatRailResizeHandle() {
  const [widthState, setWidthPx] = useRecoilState(fullScreenChatRailWidthAtom);
  const widthPx = widthState as number;
  const [isHovered, setIsHovered] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const widthRef = useRef(widthPx);
  widthRef.current = widthPx;

  useEffect(() => {
    const clampedWidth = clampFullScreenChatRailWidth(widthPx);
    if (clampedWidth !== widthPx) setWidthPx(clampedWidth);
  }, [setWidthPx, widthPx]);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startWidth = widthRef.current;
    const startX = event.clientX;
    setIsDragging(true);
    document.body.style.userSelect = "none";

    const onMove = (moveEvent: PointerEvent) => {
      const nextWidth = startWidth + moveEvent.clientX - startX;
      setWidthPx(clampFullScreenChatRailWidth(nextWidth));
    };
    const onUp = () => {
      setIsDragging(false);
      document.body.style.userSelect = "";
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      document.removeEventListener("pointercancel", onUp);
    };
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
    document.addEventListener("pointercancel", onUp);
  };

  const accent = isDragging || isHovered;

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-valuenow={Math.round(widthPx)}
      aria-valuemin={FULL_SCREEN_CHAT_RAIL_MIN_PX}
      aria-valuemax={FULL_SCREEN_CHAT_RAIL_MAX_PX}
      onPointerDown={onPointerDown}
      onPointerEnter={() => setIsHovered(true)}
      onPointerLeave={() => {
        if (!isDragging) setIsHovered(false);
      }}
      className={cn(
        "absolute inset-y-0 right-[-2px] z-sticky hidden w-1 cursor-col-resize md:block",
        isDragging && "select-none"
      )}
      data-dragging={isDragging || undefined}
    >
      <span
        className={cn(
          "absolute inset-y-0 left-1/2 w-px -translate-x-1/2",
          !isDragging && "transition-colors duration-150",
          accent ? "bg-hypertasks-header-blue" : "bg-white/15"
        )}
      />
      <span
        className={cn(
          "border pointer-events-none absolute left-1/2 top-1/2 h-6 w-[5px] -translate-x-1/2 -translate-y-1/2 rounded-full [.ht-square-corners_&]:rounded-[4px]",
          !isDragging && "transition-all duration-150",
          isDragging
            ? "scale-110 bg-hypertasks-header-blue"
            : isHovered
              ? "bg-text-light-gray"
              : "border-white/20 bg-transparent"
        )}
      />
    </div>
  );
}

function FullScreenChatBoardSelector({
  sessions,
  scope,
  onScopeChange,
}: {
  sessions: HistorySession[];
  scope: FullScreenChatScope;
  onScopeChange: (scope: FullScreenChatScope) => void;
}) {
  const sharedShortcuts = useFlag(HTPR_7766_CHAT_SHORTCUTS_FLAG);
  const { editor } = useAiChatContext();
  const currentUser = useRecoilValue(currentUserAtom);
  const [recentChatBoardIds, setRecentChatBoardIds] = useRecoilState<number[]>(
    recentChatBoardIdsAtom
  );
  const { data: allTeams } = useGetAllTeamsMinimal(currentUser?.id ?? null);
  const [isOpen, setIsOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const teams = useMemo(
    () =>
      sortBoardsByRecent(
        (allTeams ?? []) as ITeam[],
        recentChatBoardIds
      ),
    [allTeams, recentChatBoardIds]
  );
  const projectCounts = useMemo(() => {
    const counts = new Map<number, number>();
    sessions.forEach((session) => {
      if (
        session.projectId == null ||
        !("hasMessages" in session ? session.hasMessages : (session.messages?.length ?? 0) > 0)
      ) {
        return;
      }
      counts.set(session.projectId, (counts.get(session.projectId) ?? 0) + 1);
    });
    return counts;
  }, [sessions]);
  const selectedProject = teams
    .flatMap((team) => team.projects)
    .find((project) => project.id === scope);
  const selectedLabel = selectedProject
    ? projectLabel(selectedProject)
    : scope === null
      ? "All boards"
      : `Board ${scope}`;

  useEffect(() => {
    if (!isOpen || sharedShortcuts) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [isOpen, sharedShortcuts]);

  const selectScope = (nextScope: FullScreenChatScope) => {
    if (typeof nextScope === "number") {
      setRecentChatBoardIds((previousIds) =>
        [nextScope, ...previousIds.filter((id) => id !== nextScope)].slice(
          0,
          12
        )
      );
    }
    onScopeChange(nextScope);
    setIsOpen(false);
    if (sharedShortcuts) requestAnimationFrame(() => editor?.commands.focus("end"));
  };

  return (
    <div data-chat-board-selector ref={rootRef} className="relative w-full text-left">
      <button
        type="button"
        title={sharedShortcuts ? chatShortcutHint("scope") : undefined}
        aria-haspopup={sharedShortcuts ? "dialog" : "menu"}
        aria-expanded={isOpen}
        className={`flex w-full items-center justify-between gap-2 rounded-[4px] bg-kanban-active-cardbg px-3 py-2 text-left text-content transition-colors hover:bg-hover-active`}
        onClick={() => setIsOpen((open) => !open)}
      >
        <span className="min-w-0 flex-1 truncate">{selectedLabel}</span>
        <ChevronDown
          size={16}
          className={`shrink-0 text-icon-dark-gray transition-transform ${
            isOpen ? "rotate-180" : ""
          }`}
          strokeWidth={1.75}
        />
      </button>

      {isOpen && sharedShortcuts && <OptionPickerModal
        header="Chat boards"
        options={[
          { id: null, label: "All boards", checked: scope === null },
          ...teams.flatMap((team) => team.projects.map((project) => ({ id: project.id, label: projectLabel(project), hint: team.title, checked: scope === project.id }))),
        ]}
        onClose={() => { setIsOpen(false); requestAnimationFrame(() => editor?.commands.focus("end")); }}
        onSelect={({ id }) => { if (id === null || typeof id === "number") selectScope(id); }}
      />}
      {isOpen && !sharedShortcuts && (
        <div
          role="menu"
          className="absolute left-0 top-[calc(100%+6px)] z-50 max-h-60 w-full overflow-y-auto rounded-md bg-modalBackground py-1 shadow-lg scrollbar-thin hover:scrollbar-thumb-gray-500 scrollbar-thumb-gray-500 scrollbar-track-kanban-column-scrollbar dark:scrollbar-thumb-[#4F5766]"
        >
          <ChatRailFilterRow
            label="All boards"
            selected={scope === null}
            onClick={() => selectScope(null)}
          />
          {teams.map((team) => (
            <div key={team.id} className="pt-1">
              <div className="px-3 pb-1 pt-1 text-micro font-medium text-icon-dark-gray">
                {team.title}
              </div>
              {team.projects.map((project) => (
                <ChatRailFilterRow
                  key={project.id}
                  label={projectLabel(project)}
                  count={projectCounts.get(project.id) ?? 0}
                  selected={scope === project.id}
                  onClick={() => selectScope(project.id)}
                />
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ChatRailFilterRow({
  label,
  count,
  selected,
  onClick,
}: {
  label: string;
  count?: number;
  selected: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={selected}
      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-dense text-white-black transition-colors hover:bg-active-modal-element"
      onClick={onClick}
    >
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {!!count && (
        <span className="ml-auto shrink-0 text-right text-micro tabular-nums text-icon-dark-gray">
          {count}
        </span>
      )}
      {selected && <Check size={16} className="shrink-0" strokeWidth={1.75} />}
    </button>
  );
}

function CtrlTabSessionSwitch({
  groups,
  currentSessionId,
  onSelect,
  returnPath,
  editor,
}: {
  groups: { title: string; sessions: { id: string }[] }[];
  currentSessionId?: string;
  onSelect: (sessionId: string) => void;
  returnPath: string;
  editor: ChatContextType["editor"];
}) {
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const liveEditor = useRef(editor);
  liveEditor.current = editor;
  useEffect(() => {
    const handleSessionKeydown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        window.innerWidth < 768 ||
        event.key !== "Tab" ||
        !event.ctrlKey ||
        event.metaKey ||
        event.altKey
      ) return;

      event.preventDefault();
      const visibleSessions = groups.flatMap((group) => group.sessions);
      const currentIndex = visibleSessions.findIndex(
        (session) => session.id === currentSessionId
      );
      if (currentIndex < 0) return;
      const nextSession = visibleSessions[currentIndex + (event.shiftKey ? -1 : 1)];
      if (!nextSession) return;

      onSelect(nextSession.id);
      window.history.replaceState(
        null,
        "",
        buildFullScreenChatPath(returnPath, nextSession.id)
      );
      timers.current.forEach(clearTimeout);
      timers.current = [
        setTimeout(() => { focusChatComposer(liveEditor.current); }, 0),
        setTimeout(() => {
          if (!(liveEditor.current?.view.hasFocus?.() ?? false)) {
            focusChatComposer(liveEditor.current);
          }
        }, 120),
      ];
    };

    document.addEventListener("keydown", handleSessionKeydown);
    return () => document.removeEventListener("keydown", handleSessionKeydown);
  }, [groups, currentSessionId, onSelect, returnPath]);

  useEffect(() => () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  }, []);
  return null;
}

export default function Chat({ initialSessionId }: ChatProps) {
  const sharedShortcutsEnabled = useFlag(HTPR_7766_CHAT_SHORTCUTS_FLAG);
  const historyEndRef = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const searchParams = useSearchParams();
  const returnPath = resolveFullScreenChatReturnPath(
    searchParams?.get(FULL_SCREEN_CHAT_RETURN_PARAM)
  );
  const hasSelectedInitialSession = useRef(false);
  const sessionsBeforeNewSession = useRef<Set<string> | null>(null);
  const [railWidthState] = useRecoilState(fullScreenChatRailWidthAtom);
  const [fullScreenChatScopeState, setFullScreenChatScope] = useRecoilState(
    fullScreenChatScopeAtom
  );
  const [aiChatPinnedSessionIds, setAiChatPinnedSessionIds] = useRecoilState(
    aiChatPinnedSessionIdsAtom
  );
  const [storedRailFolds, setCollapsedRailSections] = useRecoilState(aiChatCollapsedRailSectionsAtom);
  const collapsedRailSections = railCollapsedSections({ stored: storedRailFolds, foldOlderByDefault: true });
  const fullScreenChatScope =
    typeof fullScreenChatScopeState === "number"
      ? fullScreenChatScopeState
      : null;
  const railWidthPx = railWidthState as number;
  const phoneChatDrawer = useFlag(HTPR_9302_PHONE_CHAT_DRAWER_FLAG);
  const isMbl = useContext(MobileViewContext);
  const [phoneRailOpen, setPhoneRailOpen] = useState(false);
  const historyTriggerRef = useRef<HTMLButtonElement>(null), wasPhoneRailOpen = useRef(false);
  const phoneRailDialogOpen = phoneChatDrawer && isMbl && phoneRailOpen;
  useEffect(() => {
    if (phoneRailDialogOpen) wasPhoneRailOpen.current = true;
    else if (wasPhoneRailOpen.current) { wasPhoneRailOpen.current = false; historyTriggerRef.current?.focus(); }
  }, [phoneRailDialogOpen]);
  const [searchQuery, setSearchQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const [searchIndex, setSearchIndex] = useState(0);
  const {
    activeSession,
    currentSession,
    showWelcomeScreen,
    deleteSession,
    selectSession,
    sessions,
    historySessions,
    sessionPagingEnabled,
    hasMoreSessions,
    isLoadingMoreSessions,
    pagingError,
    loadMoreSessions,
    refreshHistorySessions,
    startNewSession,
    setChatMounted,
    setShowAIChat,
    setAiChatAutoOpenSuppressed,
    editor,
  } = useAiChatContext();
  const [, setAiChatExplicitOpenAt] = useRecoilState(aiChatExplicitOpenAtAtom);
  const paged = sessionPagingEnabled;
  const railSessions = (sessionPagingEnabled) ? historySessions : sessions;

  useEffect(() => {
    if (paged) void refreshHistorySessions();
  }, [paged, refreshHistorySessions]);

  useEffect(() => {
    if (
      hasSelectedInitialSession.current ||
      !initialSessionId ||
      sessions.length === 0
    ) {
      return;
    }

    hasSelectedInitialSession.current = true;
    selectSession(initialSessionId);
  }, [initialSessionId, selectSession, sessions.length]);

  useEffect(() => {
    const previousSessionIds = sessionsBeforeNewSession.current;
    if (!previousSessionIds || !activeSession) return;

    const newSession = sessions.find(
      (session) => !previousSessionIds.has(session.id)
    );
    if (!newSession || newSession.id !== activeSession) return;

    sessionsBeforeNewSession.current = null;
    const path = buildFullScreenChatPath(returnPath, newSession.id);
    window.history.replaceState(null, "", path);
    const focusComposer = () => {
      try {
        editor?.view.dom.focus();
      } catch (error) {
        console.warn("[chat] Could not focus the message box", error instanceof Error ? error.message : String(error));
      }
    };
    const first = setTimeout(focusComposer, 0);
    const retry = setTimeout(() => {
      if (!(editor?.view.hasFocus?.() ?? false)) focusComposer();
    }, 120);
    return () => {
      clearTimeout(first);
      clearTimeout(retry);
    };
  }, [activeSession, editor, returnPath, router, sessions]);

  useEffect(() => {
    if (fullScreenChatScopeState !== fullScreenChatScope) {
      setFullScreenChatScope(fullScreenChatScope);
    }
  }, [
    fullScreenChatScope,
    fullScreenChatScopeState,
    setFullScreenChatScope,
  ]);

  const { pinnedSessions, sessionGroups } = useMemo(() => getChatRailSessions(
    railSessions, fullScreenChatScope, aiChatPinnedSessionIds, searchQuery
  ), [aiChatPinnedSessionIds, searchQuery, railSessions, fullScreenChatScope]);
  const displayedSessionGroups = useMemo(() => [
    ...(pinnedSessions.length > 0
      ? [{ title: "Pinned" as const, sessions: pinnedSessions }]
      : []),
    ...sessionGroups,
  ], [pinnedSessions, sessionGroups]);

  const displayedSessions = displayedSessionGroups.flatMap((group) => group.sessions);
  const holdRailPaging = searchQuery.trim().length === 0
    && displayedSessionGroups.some((group) => collapsedRailSections.includes(group.title));

  useEffect(() => {
    if (!paged || holdRailPaging || !hasMoreSessions || isLoadingMoreSessions || pagingError || !historyEndRef.current) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void loadMoreSessions();
    }, { root: historyEndRef.current.parentElement });
    observer.observe(historyEndRef.current);
    return () => observer.disconnect();
  }, [paged, holdRailPaging, hasMoreSessions, isLoadingMoreSessions, pagingError, loadMoreSessions]);

  const handleStartNewSession = () => {
    sessionsBeforeNewSession.current = new Set(
      sessions.map((session) => session.id)
    );
    const creation = startNewSession();
    return creation;
  };

  const handleTogglePinnedSession = (
    event: React.MouseEvent<HTMLButtonElement>,
    sessionId: string
  ) => {
    event.stopPropagation();
    event.preventDefault();
    setAiChatPinnedSessionIds((pinnedSessionIds) =>
      pinnedSessionIds.includes(sessionId)
        ? pinnedSessionIds.filter((id) => id !== sessionId)
        : [...pinnedSessionIds, sessionId]
    );
  };

  const handleDeleteSession = (
    event: React.MouseEvent<HTMLButtonElement>,
    sessionId: string
  ) => {
    event.stopPropagation();
    event.preventDefault();
    if (window.confirm("Delete this chat?")) {
      void deleteSession(sessionId);
    }
  };

  const switchToDocked = () => {
    setChatMounted(true);
    setAiChatExplicitOpenAt(Date.now());
    setShowAIChat(true);
    setAiChatAutoOpenSuppressed(false);

    router.replace(returnPath);
  };
  const shortcuts = useChatShortcuts({
    enabled: sharedShortcutsEnabled,
    onNewChat: handleStartNewSession,
    sessionIds: displayedSessions.map((session) => session.id),
    onSelectSession: (id) => {
      selectSession(id);
      window.history.replaceState(null, "", buildFullScreenChatPath(returnPath, id));
    },
    onSearch: () => { setSearchIndex(0); searchRef.current?.focus(); },
    onExpand: switchToDocked,
  });

  const sectionLabelClass = `flex w-full items-center gap-1 rounded-[4px] pb-1 pt-2 text-left text-micro font-medium text-icon-dark-gray px-1`;
  const sessionSections: React.ReactElement[] = [];
  for (const group of displayedSessionGroups) {
    const shut = searchQuery.trim().length === 0 && collapsedRailSections.includes(group.title);
    const rows: React.ReactElement[] = [];
    for (const session of group.sessions) {
      const isActive = session.id === currentSession?.id;
      const isPinned = aiChatPinnedSessionIds.includes(session.id);
      rows.push(
        <li key={session.id}>
          <div
            className={`group relative flex w-full items-center rounded-[4px] transition-colors hover:bg-hover-active ${
              isActive || (shortcuts.enabled && searchQuery && displayedSessions[searchIndex]?.id === session.id) ? "bg-kanban-active-cardbg" : ""
            }`}
          >
            <button
              type="button"
              aria-current={shortcuts.enabled && displayedSessions[searchIndex]?.id === session.id && searchQuery ? "true" : undefined}
              onClick={() => {
                selectSession(session.id);
                router.replace(buildFullScreenChatPath(returnPath, session.id));
                if (phoneChatDrawer && isMbl) setPhoneRailOpen(false);
              }}
              className={`flex min-w-0 flex-1 items-center gap-3 text-left text-content h-[29px] px-1`}
            >
              <span className="min-w-0 flex-1 truncate">{session.title}</span>
              {isPinned && (
                <Pin
                  size={14}
                  aria-hidden
                  fill="currentColor"
                  strokeWidth={1.75}
                  className="shrink-0 text-icon-dark-gray group-hover:opacity-0"
                />
              )}
              <span className="shrink-0 text-micro text-icon-dark-gray transition-opacity group-hover:opacity-[0]">
                {formatDateDifference(session.updatedAt)}
              </span>
            </button>
            <div className="pointer-events-none absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-0.5 opacity-[0] transition-opacity group-hover:pointer-events-auto group-hover:opacity-100">
              <button
                type="button"
                title={shortcuts.enabled ? chatShortcutHint("pin") : undefined}
                aria-label={isPinned ? "Unpin chat" : "Pin chat"}
                onClick={(event) => handleTogglePinnedSession(event, session.id)}
                className={cn(
                  "rounded-[4px] p-1 text-icon-dark-gray transition-colors hover:bg-hover-active hover:text-white-black",
                  isPinned && "text-white-black"
                )}
              >
                <Pin size={16} fill={isPinned ? "currentColor" : "none"} strokeWidth={1.75} />
              </button>
              <button
                type="button"
                title={shortcuts.enabled ? chatShortcutHint("delete") : undefined}
                aria-label="Delete chat"
                onClick={(event) => handleDeleteSession(event, session.id)}
                className="rounded-[4px] p-1 text-icon-dark-gray transition-colors hover:bg-hover-active hover:text-white-black"
              >
                <Trash2 size={16} strokeWidth={1.75} />
              </button>
            </div>
          </div>
        </li>
      );
    }
    sessionSections.push(
      <section key={group.title} className="mb-[16px]">
        <button
          type="button"
          data-chat-rail-section=""
          aria-expanded={!shut}
          onClick={() => {
            if (searchQuery.trim().length > 0) return;
            setCollapsedRailSections((stored) => nextCollapsedRailSections({ stored, title: group.title, wasShut: shut, foldOlderByDefault: true }));
          }}
          className={sectionLabelClass}
        >
          <ChevronDown
            size={14}
            strokeWidth={1.75}
            aria-hidden
            className={cn("shrink-0 transition-transform", shut && "-rotate-90")}
          />
          {group.title}
        </button>
        {!shut && (
          <ul className="space-y-2">{rows}</ul>
        )}
      </section>
    );
  }

  return (
    <main ref={shortcuts.surfaceRef} data-ai-chat-surface={shortcuts.enabled ? "fullscreen" : undefined} onKeyDownCapture={sharedShortcutsEnabled ? shortcuts.onKeyDownCapture : undefined} tabIndex={shortcuts.enabled ? -1 : undefined} className="flex h-SVH-full min-h-0 w-full overflow-hidden bg-ai-chat text-white-black">
      {shortcuts.modal}
      {!shortcuts.enabled && (
        <CtrlTabSessionSwitch
          groups={displayedSessionGroups}
          currentSessionId={currentSession?.id}
          onSelect={selectSession}
          returnPath={returnPath}
          editor={editor}
        />
      )}
      {phoneChatDrawer && isMbl && phoneRailOpen && (
        <div aria-hidden="true" className="fixed inset-0 z-popup bg-black/40" onPointerDown={() => setPhoneRailOpen(false)} />
      )}
      <aside id={phoneChatDrawer && isMbl && phoneRailOpen ? "ai-chat-phone-history" : undefined} role={phoneChatDrawer && isMbl && phoneRailOpen ? "dialog" : undefined} aria-modal={phoneChatDrawer && isMbl && phoneRailOpen ? true : undefined} aria-label={phoneChatDrawer && isMbl && phoneRailOpen ? "Past chats" : undefined}
        className={phoneChatDrawer && isMbl && phoneRailOpen
          ? "fixed inset-y-0 left-0 z-popup flex h-full w-[min(20rem,85vw)] shrink-0 flex-col border-r border-light-black-border-1 bg-modalBackground pt-[max(0.25rem,env(safe-area-inset-top))] pb-[max(0.25rem,env(safe-area-inset-bottom))] pl-[max(0.25rem,env(safe-area-inset-left))] shadow-[0_8px_30px_rgba(0,0,0,0.45)]"
          : "relative hidden h-full shrink-0 flex-col border-r border-light-black-border-1 bg-modalBackground md:flex"}
        style={phoneChatDrawer && isMbl && phoneRailOpen ? undefined : { width: clampFullScreenChatRailWidth(railWidthPx) }}
      >
        {phoneChatDrawer && isMbl && <div className="flex justify-end px-1 pt-1"><button type="button" aria-label="Close past chats" onClick={() => setPhoneRailOpen(false)} className="flex h-11 w-11 touch-manipulation items-center justify-center rounded-[4px] text-icon-dark-gray transition-colors hover:bg-hover-active hover:text-white-black"><X size={16} strokeWidth={1.75} aria-hidden /></button></div>}
        <div className="p-3">
          <button
            type="button"
            onClick={phoneChatDrawer && isMbl ? () => { setPhoneRailOpen(false); handleStartNewSession(); } : handleStartNewSession}
            title={shortcuts.enabled ? chatShortcutHint("new") : undefined}
            className={`flex w-full items-center gap-2 rounded-[4px] bg-kanban-active-cardbg px-3 py-2 text-left text-content transition-colors hover:bg-hover-active`}
          >
            <SquarePen
              size={16}
              className="shrink-0 text-icon-dark-gray"
              strokeWidth={1.75}
            />
            <span>New chat</span>
          </button>
        </div>

        {false}

        <div className="px-3 pb-3">
          <div className="relative">
            <Search
              size={14}
              className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-icon-dark-gray"
              strokeWidth={1.75}
            />
            <input
              ref={searchRef}
              type="search"
              title={shortcuts.enabled ? chatShortcutHint("search") : undefined}
              value={searchQuery}
              onChange={(event) => { setSearchQuery(event.target.value); setSearchIndex(0); }}
              onKeyDown={shortcuts.enabled ? (event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                const results = displayedSessions;
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  setSearchIndex((index) => Math.max(0, Math.min(results.length - 1, index + (event.key === "ArrowDown" ? 1 : -1))));
                } else if (event.key === "Enter" && results[searchIndex]) {
                  event.preventDefault();
                  selectSession(results[searchIndex].id);
                  window.history.replaceState(null, "", buildFullScreenChatPath(returnPath, results[searchIndex].id));
                  requestAnimationFrame(() => editor?.commands.focus("end"));
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  setSearchQuery("");
                  requestAnimationFrame(() => editor?.commands.focus("end"));
                }
              } : undefined}
              placeholder="Search chats"
              aria-label="Search chats"
              className="w-full border-0 border-b border-light-black-border-1 bg-transparent py-2 pl-7 pr-2 text-content text-white-black outline-none placeholder:text-icon-dark-gray"
            />
          </div>
        </div>

        <div
          className="min-h-0 flex-1 overflow-y-auto px-2 pb-3 scrollbar-thin hover:scrollbar-thumb-gray-500 scrollbar-thumb-gray-500 scrollbar-track-kanban-column-scrollbar dark:scrollbar-thumb-[#4F5766]"
          onScroll={(event) => {
            const rail = event.currentTarget;
            if (paged && hasMoreSessions && !isLoadingMoreSessions && rail.scrollTop + rail.clientHeight >= rail.scrollHeight - 40) {
              void loadMoreSessions();
            }
          }}
        >
          <div className="px-2">
            {(sessionPagingEnabled) && pagingError && (
              <p role="alert" className="px-3 py-2 text-meta text-icon-dark-gray">
                Couldn’t load older chats. Scroll to try again.
              </p>
            )}
            {displayedSessionGroups.length === 0 ? (
              <p className="px-3 py-2 text-meta text-icon-dark-gray">
                {searchQuery ? "No chats found" : "No previous chats"}
              </p>
            ) : (
              sessionSections
            )}
          </div>
          {(sessionPagingEnabled) && hasMoreSessions && <div ref={historyEndRef} className="h-1" aria-hidden />}
        </div>
        <FullScreenChatRailResizeHandle />
      </aside>

      <section className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center justify-between px-3 md:px-4">
          <div className="flex min-w-0 items-center gap-2">
            <h1 className="truncate text-content font-medium">
              {currentSession?.title ?? "AI Chat"}
            </h1>
            {phoneChatDrawer && isMbl && (
              <button type="button" ref={historyTriggerRef} onClick={() => setPhoneRailOpen((open) => !open)} aria-label="Chat history" aria-expanded={phoneRailOpen} aria-controls="ai-chat-phone-history"
                className="flex h-11 w-11 touch-manipulation items-center justify-center rounded-[4px] text-icon-dark-gray transition-colors hover:bg-hover-active hover:text-white-black">
                <History size={20} strokeWidth={1.75} />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={switchToDocked}
            aria-label="Exit full-screen AI chat"
            title="Exit full screen"
            className="rounded-[4px] p-1 text-icon-dark-gray transition-colors hover:bg-hover-active hover:text-white-black"
          >
            <Minimize2 size={16} strokeWidth={1.75} />
          </button>
        </header>

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="min-h-0 flex-1 overflow-hidden">
            <div className="mx-auto flex h-full w-full max-w-[800px] flex-col">
              {showWelcomeScreen ? <WelcomeScreen /> : <MessageList />}
            </div>
          </div>
          <div className="mx-auto w-full max-w-[800px] shrink-0">
            <AI_Tiptap_Container />
          </div>
        </div>
      </section>
    </main>
  );
}
