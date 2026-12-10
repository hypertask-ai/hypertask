import { userIdSchema, type AgentId } from "@/lib/identity";
import type { AgentTokenTeamScope } from "@/lib/mcp/auth/types";
import type { IUser } from "@/models/model";
import prisma from "@/lib/prisma";
import { assignmentActivityUserSelect } from "../activities/createAssignedActivity";
import { taskBaseUri } from "@/utils";
import { publicAgentSelect } from "@/lib/agents/publicAgent";
import {
  persistBoardWebhookEvent,
  publishBoardWebhookDeliveries,
} from "@/lib/mcp/webhooks/outbox";
import type { WebhookDelivery } from "@/lib/mcp/webhooks/events";
import {
  AgentMutationLeaseConflictError,
  assertAgentAssignmentChangeAllowed,
  cancelAgentMutationLeaseForHumanOverride,
} from "@/lib/mcp/tasks/agentMutationFence";
import type { IRemoveAssigneeProps } from "./assign";

export const clearHumanAssigneesImpl = async (
  currentUser: {
    id: number;
    email: string;
    displayName?: string | null;
    photoURL?: string | null;
  },
  taskId: number,
  finishRemovingAssignee: (props: IRemoveAssigneeProps) => Promise<unknown>,
  agentAssignerId?: AgentId,
  teamScope?: AgentTokenTeamScope | null,
) => {
  try {
    const actor: IUser = {
      id: currentUser.id,
      email: currentUser.email,
      displayName: currentUser.displayName ?? undefined,
      photoURL: currentUser.photoURL ?? undefined,
      uid: "",
      stripe_customer_id: "",
      joinedAt: new Date(),
      UserSettingId: "",
      UserSetting: {} as IUser["UserSetting"],
    };
    const task = await prisma.task.findUnique({ where: { id: taskId } });
    if (!task) {
      return { status: 400, json: { message: "Task not found" } };
    }

    const clearAtomically = async () => {
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          return await prisma.$transaction(
            async (tx) => {
              await assertAgentAssignmentChangeAllowed(
                tx,
                taskId,
                agentAssignerId,
                currentUser.id,
                { allowHumanOverride: !agentAssignerId, teamScope }
              );
              const current = await tx.assignees.findMany({
                where: { taskId, agentId: null },
                include: {
                  user: {
                    select: assignmentActivityUserSelect,
                  },
                  agent: {
                    select: { id: true, userId: true, photoURL: true, displayName: true },
                  },
                  agentAssigner: {
                    select: { id: true, userId: true, photoURL: true, displayName: true },
                  },
                },
              });
              if (current.length > 0 && !agentAssignerId) {
                await cancelAgentMutationLeaseForHumanOverride(
                  tx,
                  taskId,
                  currentUser.id
                );
              }
              if (current.length > 0) {
                const removedUserIds = [
                  ...new Set(current.map((assign) => assign.userId)),
                ];
                await tx.notification.deleteMany({
                  where: {
                    type: "Assigned",
                    taskId,
                    userId: { in: removedUserIds },
                    agentId: null,
                  },
                });
              }
              await tx.assignees.deleteMany({ where: { taskId, agentId: null } });
              const boardWebhookDeliveryIds: string[] = [];
              for (const removedUserId of [
                ...new Set(current.map((assign) => assign.userId)),
              ]) {
                const unassignedEvent: WebhookDelivery = {
                  event: "task.unassigned",
                  data: {
                    task: {
                      id: taskId,
                      ticketNumber: task.ticketNumber,
                      projectId: task.projectId,
                      title: task.title,
                    },
                    action: "unassigned",
                    assignee: { userId: removedUserId, agentId: null },
                    actor: {
                      userId: currentUser.id,
                      agentId: agentAssignerId ?? null,
                    },
                  },
                };
                boardWebhookDeliveryIds.push(
                  ...(await persistBoardWebhookEvent(
                    tx,
                    task.projectId,
                    unassignedEvent,
                  )),
                );
              }
              const remaining = await tx.assignees.findMany({
                where: { taskId },
                include: {
                  user: true,
                  agent: { select: publicAgentSelect },
                },
              });
              return { removed: current, remaining, boardWebhookDeliveryIds };
            },
            { isolationLevel: "Serializable" }
          );
        } catch (transactionError) {
          const code =
            typeof transactionError === "object" && transactionError !== null && "code" in transactionError
              ? (transactionError as { code?: unknown }).code
              : null;
          if (code !== "P2034" || attempt === 3) throw transactionError;
          await new Promise((resolve) => setTimeout(resolve, attempt * 25));
        }
      }
      throw new Error("Assignee clear retry limit exceeded");
    };

    const cleared = await clearAtomically();
    await publishBoardWebhookDeliveries(cleared.boardWebhookDeliveryIds);

    const uniqueRemoved = [
      ...new Map(
        cleared.removed.map((assign) => [assign.userId, assign])
      ).values(),
    ];
    const afterAppDomain = `${taskBaseUri}project-${task.projectId}/${task.uniqueIndex}`;
    for (const assign of uniqueRemoved) {
      try {
        const devices = await prisma.subscribedDevices.findMany({
          where: { userId: assign.userId },
          include: { user: true },
        });
        await finishRemovingAssignee({
          afterAppDomain,
          devices,
          taskId,
          userId: userIdSchema.parse(assign.userId),
          task,
          currentUser: actor,
          agentAssignerId,
          assign,
          assigneeIntent: "Unassigned",
          skipNotificationCleanup: true,
        });
      } catch (sideEffectError) {
        console.warn(
          `Failed to finish assignee clear side effects for task ${taskId} and user ${assign.userId}:`,
          sideEffectError
        );
      }
    }

    return {
      status: 200,
      json: { body: cleared.remaining, assignStatus: "Unassigned" as const },
    };
  } catch (error) {
    if (error instanceof AgentMutationLeaseConflictError) {
      return { status: 409, json: { message: error.message } };
    }
    console.error("clearHumanAssignees error:", error);
    return { status: 500, json: { message: "Internal server error" } };
  }
};
