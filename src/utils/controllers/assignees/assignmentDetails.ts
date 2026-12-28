import type { AgentId, UserId } from "@/lib/identity";
import prisma from "@/lib/prisma";
import type { IFCMReqBody, IUserActor } from "@/models/model";
import createAssignedActivity from "../activities/createAssignedActivity";
import type { AssigneeRow } from "./assigneeRows";
import type { ICreateAssigneeProps } from "./assignmentTransaction";

export type AssigneeIntent = "assign" | "unassign" | "toggle";

export type AssignmentOutcome =
  "created" | "already-assigned" | "already-unassigned" | "removed" | "stale-task";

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

export async function waitBeforeTransactionRetry(error: unknown, attempt: number, maxAttempts: number) {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? (error as { code?: unknown }).code
      : null;
  if (code !== "P2034" || attempt === maxAttempts) throw error;
  await new Promise((resolve) => setTimeout(resolve, attempt * 25));
}

export const skippedAssignment = <
  Outcome extends "already-assigned" | "stale-task",
  Assign extends { id: AssigneeRow["id"] } | null,
>(outcome: Outcome, assign: Assign) => ({
  assign,
  outcome,
  webhookDeliveryIds: [] as string[],
  boardWebhookDeliveryIds: [] as string[],
});

export const skippedRemoval = <Outcome extends "already-unassigned" | "stale-task">(
  outcome: Outcome,
) => ({ outcome, activityCommentIds: [] as number[] });

export function createdActivityCommentIds({ outcome, activityCommentId }: {
  outcome: AssignmentOutcome;
  activityCommentId?: number | null;
}): number[] {
  return outcome === "created" &&
    typeof activityCommentId === "number" &&
    Number.isSafeInteger(activityCommentId) &&
    activityCommentId > 0
    ? [activityCommentId]
    : [];
}

export const findAssigneeDevices = (userId: number) =>
  prisma.subscribedDevices.findMany({
    where: { userId },
    include: { user: true }, relationLoadStrategy: "join",
  });

export async function assignerDisplayName(
  currentUser: Pick<IUserActor, "displayName">,
  agentAssignerId?: AgentId,
  knownAgentName?: string | null,
): Promise<string> {
  if (!agentAssignerId) return currentUser.displayName ?? "User";
  const name = knownAgentName ?? (await prisma.agent.findUnique({
    where: { id: agentAssignerId },
    select: { displayName: true },
  }))?.displayName;
  return `${name} (Agent)`;
}

export const recordAssignmentActivity = ({ taskId, userId, updatedStatus, currentUser, assign }: {
  taskId: number;
  userId: UserId;
  updatedStatus: "Assigned" | "Unassigned";
  currentUser: IUserActor;
  assign: Pick<AssigneeRow, "user" | "agent" | "agentAssigner">;
}) =>
  createAssignedActivity({
    taskId,
    updatedStatus,
    toUser: {
      userId,
      user: assign.user,
      displayName: assign.user.displayName!,
    },
    fromUser: {
      userId: currentUser.id,
      user: currentUser,
      displayName: currentUser.displayName!,
    },
    fromAgent: assign.agentAssigner,
    toAgent: assign.agent,
  });

export const assignedNotificationPayload = (
  { task, taskId, userId, currentUser, agentId, agentAssignerId }: Pick<
    ICreateAssigneeProps,
    "task" | "taskId" | "userId" | "currentUser" | "agentId" | "agentAssignerId"
  >,
  assignId: AssigneeRow["id"],
) => ({
  assignId,
  userId,
  taskId,
  projectId: task.projectId,
  type: "Assigned",
  fromUserId: currentUser.id,
  ...(agentAssignerId ? { fromAgentId: agentAssignerId } : {}),
  ...(agentId ? { agentId } : {}),
});

export const assignmentPushBody = ({ task, taskId, devices, afterAppDomain, ...message }: Pick<
  ICreateAssigneeProps,
  "task" | "taskId" | "devices" | "afterAppDomain"
> & Pick<IFCMReqBody, "type" | "notificationTitle" | "payload">): IFCMReqBody => ({
  ...message,
  notificationBody: task.title,
  devices,
  taskId,
  taskTitle: task.title,
  afterAppDomain,
});
