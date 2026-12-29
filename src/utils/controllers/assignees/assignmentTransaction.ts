import type { Prisma } from "@prisma/client";
import type { AgentId, UserId } from "@/lib/identity";
import type { AgentId as LeaseAgentId, UserId as LeaseUserId } from "@/lib/ids";
import type { AgentTokenTeamScope } from "@/lib/mcp/auth/types";
import type { IUserActor } from "@/models/model";
import type { AgentWebhookEventInput } from "@/lib/agentWebhooks/events";
import { persistAgentRunTriggerWebhooks, persistAgentWebhookEvent } from "@/lib/agentWebhooks/outbox";
import { persistBoardWebhookEvent } from "@/lib/mcp/webhooks/outbox";
import type { WebhookDelivery, WebhookEventPayload, WebhookTaskReference } from "@/lib/mcp/webhooks/events";
import type { AssigneeRow } from "./assigneeRows";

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
  currentUser: IUserActor;
  agentId?: AgentId;
  agentAssignerId?: AgentId;
  assigneeIntent: "Assigned" | "Unassigned";
  expectedProjectId?: number;
  expectedSectionId?: number | null;
  allowHumanOverride?: boolean;
  teamScope?: AgentTokenTeamScope | null;
  allowNonNormalLeaseAdoption?: boolean;
}

type AssignedWebhookInput = Parameters<typeof persistAgentRunTriggerWebhooks>[1];

type AssignmentWebhookContext = Pick<
  ICreateAssigneeProps,
  "task" | "taskId" | "currentUser" | "agentAssignerId"
> & { assign: Pick<AssigneeRow, "agentAssigner"> };

function webhookFields({ task, taskId, currentUser, agentAssignerId, assign }: AssignmentWebhookContext) {
  const { projectId, ticketNumber, title } = task;
  const actor = { userId: currentUser.id as LeaseUserId, agentId: agentAssignerId as string | undefined as LeaseAgentId | undefined ?? null };
  const displayName =
    assign.agentAssigner?.displayName?.trim() ||
    currentUser.displayName?.trim() ||
    "Hypertask user";
  return {
    agentEvent: { projectId, taskId, ticketNumber, taskTitle: title, actor: { ...actor, displayName } } as Pick<AgentWebhookEventInput, "projectId" | "taskId" | "ticketNumber" | "taskTitle" | "actor">,
    boardTask: { id: taskId, ticketNumber, projectId, title } as WebhookTaskReference,
    actor,
  };
}

export async function persistAssignedWebhooks(
  tx: Prisma.TransactionClient,
  { userId, agentId, ...context }: AssignmentWebhookContext & { userId: UserId; agentId?: AgentId },
) {
  const { agentEvent, boardTask, actor } = webhookFields(context);
  const webhookDeliveryIds = agentId
    ? await persistAgentRunTriggerWebhooks(tx, { event: "task.assigned", agentId, ...agentEvent } as Omit<AssignedWebhookInput, "agentId"> & { agentId: string } as AssignedWebhookInput)
    : [];
  const assignedEvent: WebhookDelivery = {
    event: "task.assigned",
    data: { task: boardTask, action: "assigned", assignee: { userId, agentId: agentId ?? null } as { userId: number; agentId: string | null } as WebhookEventPayload<"task.assigned">["assignee"], actor },
  };
  const boardWebhookDeliveryIds = await persistBoardWebhookEvent(tx, boardTask.projectId, assignedEvent);
  return { webhookDeliveryIds, boardWebhookDeliveryIds };
}

export async function persistUnassignedWebhooks(
  tx: Prisma.TransactionClient,
  { userId, ...context }: AssignmentWebhookContext & {
    userId: number;
    assign: Pick<AssigneeRow, "agentId">;
  },
) {
  const { agentId } = context.assign;
  const { agentEvent, boardTask, actor } = webhookFields(context);
  const agentWebhookDeliveryId = agentId
    ? await persistAgentWebhookEvent(tx, { event: "task.unassigned", agentId, ...agentEvent } as AgentWebhookEventInput)
    : null;
  const unassignedEvent: WebhookDelivery = {
    event: "task.unassigned",
    data: { task: boardTask, action: "unassigned", assignee: { userId, agentId: agentId ?? null } as WebhookEventPayload<"task.unassigned">["assignee"], actor },
  };
  const boardWebhookDeliveryIds = await persistBoardWebhookEvent(tx, boardTask.projectId, unassignedEvent);
  return { agentWebhookDeliveryId, boardWebhookDeliveryIds };
}

export async function isAssignmentTaskStale(
  tx: Prisma.TransactionClient,
  { taskId, expectedProjectId, expectedSectionId, requireNormal = false }: Pick<
    ICreateAssigneeProps,
    "taskId" | "expectedProjectId" | "expectedSectionId"
  > & { requireNormal?: boolean },
): Promise<boolean> {
  if (expectedProjectId === undefined && expectedSectionId === undefined) return false;
  const currentTask = await tx.task.findUnique({
    where: { id: taskId },
    select: { projectId: true, sectionId: true, status: true },
  });
  return (
    !currentTask ||
    (requireNormal && currentTask.status !== "Normal") ||
    (expectedProjectId !== undefined && currentTask.projectId !== expectedProjectId) ||
    (expectedSectionId !== undefined && currentTask.sectionId !== expectedSectionId)
  );
}
