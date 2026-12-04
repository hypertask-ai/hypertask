import type { AgentId, UserId, AssigneeIdentity } from "@/lib/identity";
import type { AgentTokenTeamScope } from "@/lib/mcp/auth/types";
import type { IUser } from "@/models/model";
import type { Prisma } from "@prisma/client";
import type { WebhookDelivery } from "@/lib/mcp/webhooks/events";

export type AssigneeIntent = "assign" | "unassign" | "toggle";

export const assigneeAgentSelect = {
  id: true,
  userId: true,
  photoURL: true,
  displayName: true,
} satisfies Prisma.AgentSelect;

const ASSIGNEE_UNIQUE_INDEXES = [
  "Assignees_taskId_userId_person_key",
  "Assignees_taskId_agentId_key",
] as const;

export function isAssigneeUniqueIndexError(error: unknown): boolean {
  if ((error as { code?: string } | null)?.code !== "P2002") return false;
  const metaText = JSON.stringify(
    (error as { meta?: unknown } | null)?.meta ?? ""
  );
  return ASSIGNEE_UNIQUE_INDEXES.some((name) => metaText.includes(name));
}

export interface ICreateAssigneeProps {
  afterAppDomain: string;
  devices: any;
  taskId: number;
  userId: UserId;
  task: {
    id: number;
    projectId: number;
    title: string;
    ticketNumber: string | null;
  };
  currentUser: IUser;
  agentId?: AgentId;
  agentAssignerId?: AgentId;
  assigneeIntent: "Assigned" | "Unassigned";
  expectedProjectId?: number;
  expectedSectionId?: number | null;
  allowHumanOverride?: boolean;
  teamScope?: AgentTokenTeamScope | null;
  allowNonNormalLeaseAdoption?: boolean;
}
export interface IRemoveAssigneeProps extends ICreateAssigneeProps {
  skipNotificationCleanup?: boolean;
  assign: {
    id: number;
    assignerId: number | null;
    taskId: number;
    userId: number;
    agentId: string | null;
    assignedAt: Date;
    user: {
      id: number;
      displayName?: string | null;
      email: string;
      photoURL?: string | null;
    };
    agent: {
      id: string;
      userId: number;
      displayName: string;
      photoURL?: string | null;
    } | null;
    agentAssigner: {
      id: string;
      userId: number;
      displayName: string;
      photoURL?: string | null;
    } | null;
  };
}

export interface IRemoveMatchingAssigneesProps extends ICreateAssigneeProps {
  skipNotificationCleanup?: boolean;
  assigns: IRemoveAssigneeProps["assign"][];
  agentIds?: AgentId[];
}

export type AssigneeOptions = {
  intent?: AssigneeIntent;
  teamScope?: AgentTokenTeamScope | null;
  expectedProjectId?: number;
  expectedSectionId?: number | null;
  allowHumanOverride?: boolean;
};

export type AssigneeWhere =
  | ({ taskId: number } & AssigneeIdentity)
  | {
      taskId: number;
      userId: UserId;
      OR: Array<{ agentId: null } | { agent: { userId: number } }>;
    };

export function assigneeWebhookEvent(
  action: "assigned" | "unassigned",
  task: ICreateAssigneeProps["task"],
  taskId: number,
  userId: number,
  agentId: string | null | undefined,
  actorUserId: number,
  actorAgentId?: AgentId,
): WebhookDelivery {
  const data = {
    task: {
      id: taskId,
      ticketNumber: task.ticketNumber,
      projectId: task.projectId,
      title: task.title,
    },
    action,
    assignee: { userId, agentId: agentId ?? null },
    actor: { userId: actorUserId, agentId: actorAgentId ?? null },
  };
  return action === "assigned"
    ? { event: "task.assigned", data }
    : { event: "task.unassigned", data: { ...data, action } };
}
