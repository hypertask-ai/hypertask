"use client";

import { type SerializedChatTicketProposal } from "@/lib/agents/chatTicketProposal";
import type { ProjectId } from "@/lib/ids";
import { IProject, IUser } from "@/models/model";
export const AWAITING_POLL_MS = 4000;
export const ACTIVITY_POLL_MS = 5000;
export const CHAT_AVAILABILITY_POLL_MS = 30_000;
export const AWAITING_POLL_MAX_MS = 3 * 60 * 1000;
export const MAX_MESSAGE_LENGTH = 8000;
export const DETAILS_COLLAPSED_KEY = "agentChat.detailsCollapsed";

export type TChatMessage = {
  id: string;
  role: "human" | "assistant" | "system";
  content: string;
  createdAt: string;
  proposal?: SerializedChatTicketProposal | null;
};

export type TProposalAction = (
  proposalId: string,
  action: "confirm" | "dismiss",
) => Promise<void>;

export type TAgentChatSession = { id: string; agentId: string };
export interface IProp {
  currentUser: IUser;
  roomsEnabled: boolean;
  embedded?: { projectId: ProjectId; agent: import("../AgentsRegister").TAgent; active: boolean; requestId?: number; sessionId?: string; draftKey?: string; routedDraft?: { text: string; requestId: number }; onRoutedDraftConsumed?: (requestId: number) => void };
}

export type SidebarChatAgent = {
  id: string;
  displayName: string;
  photoURL: string | null;
  runtimeType: "NATIVE" | "EXTERNAL";
  sessionId: string | null;
  draftKey?: string;
  hasMoreSessions?: boolean;
  sessions?: Pick<import("@/models/model").IChatSession, "id" | "title" | "createdAt" | "updatedAt">[];
  status: "connected" | "working" | "waiting" | "stalled" | "offline" | null;
  deliveryMode: "webhook" | "polling" | null;
};

export type SidebarChatTarget =
  | { kind: "ai" }
  | { kind: "external-agent" | "native-agent"; agent: SidebarChatAgent };

export interface SidebarChatContext {
  projectId: number;
  target: SidebarChatTarget;
  agents: SidebarChatAgent[];
  error: string | null;
  onSelect: (target: SidebarChatTarget) => void;
  onSelectSession: (sessionId: string) => void;
  onRetry: () => void;
  onSelectAgentSession?: (agent: SidebarChatAgent, sessionId: string) => void;
  onStartAgentSession?: (agent: SidebarChatAgent) => void;
  onLoadMoreAgentSessions?: (agent: SidebarChatAgent) => void;
}


export const EMPTY_PROJECTS: IProject[] = [];
