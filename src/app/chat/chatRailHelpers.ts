import type { ChatContextType } from "@/lib/contexts/Multipages/AI_Agent/AI_Agent_Chat_Context";
import type { IProject } from "@/models/model";

export const MS_PER_DAY = 24 * 60 * 60 * 1000;
export const FULL_SCREEN_CHAT_RAIL_MIN_PX = 200;
export const FULL_SCREEN_CHAT_RAIL_MAX_PX = 480;

export function clampFullScreenChatRailWidth(width: number) {
  return Math.max(
    FULL_SCREEN_CHAT_RAIL_MIN_PX,
    Math.min(FULL_SCREEN_CHAT_RAIL_MAX_PX, width)
  );
}

export type HistorySession = ChatContextType["historySessions"][number];

export type SessionGroup = {
  title: "Today" | "Previous 7 days" | "Older";
  sessions: HistorySession[];
};

export type FullScreenChatScope = number | null;

export function projectLabel(project: IProject) {
  return project.title ?? project.name;
}

export function groupSessions(sessions: HistorySession[]): SessionGroup[] {
  const now = new Date();
  const startOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate()
  ).getTime();
  const previousSevenDays = startOfToday - 7 * MS_PER_DAY;
  const groups: SessionGroup[] = [
    { title: "Today", sessions: [] },
    { title: "Previous 7 days", sessions: [] },
    { title: "Older", sessions: [] },
  ];

  sessions.forEach((session) => {
    const updatedAt = new Date(session.updatedAt).getTime();
    if (updatedAt >= startOfToday) {
      groups[0].sessions.push(session);
    } else if (updatedAt >= previousSevenDays) {
      groups[1].sessions.push(session);
    } else {
      groups[2].sessions.push(session);
    }
  });

  return groups.filter((group) => group.sessions.length > 0);
}

export function focusChatComposer(editor: ChatContextType["editor"]) {
  const dom = editor?.view?.dom as HTMLElement | undefined;
  if (!dom || !document.contains(dom)) return false;
  try {
    dom.focus({ preventScroll: true });
  } catch (error) {
    console.warn("[chat] Could not focus the message box", error instanceof Error ? error.message : String(error));
  }
  return document.activeElement === dom;
}

export function getChatRailSessions(
  railSessions: HistorySession[],
  fullScreenChatScope: FullScreenChatScope,
  aiChatPinnedSessionIds: string[],
  searchQuery: string
) {
  const query = searchQuery.trim().toLowerCase();
  const visibleSessions = railSessions
    .filter((session) => "hasMessages" in session ? session.hasMessages : (session.messages?.length ?? 0) > 0)
    .filter((session) =>
      fullScreenChatScope === null
        ? true
        : session.projectId === fullScreenChatScope
    )
    .filter((session) => session.title.toLowerCase().includes(query))
    .sort(
      (a, b) =>
        new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
    );
  const pinnedSessionIds = new Set(aiChatPinnedSessionIds);

  return {
    pinnedSessions: visibleSessions.filter((session) =>
      pinnedSessionIds.has(session.id)
    ),
    sessionGroups: groupSessions(
      visibleSessions.filter((session) => !pinnedSessionIds.has(session.id))
    ),
  };
}
