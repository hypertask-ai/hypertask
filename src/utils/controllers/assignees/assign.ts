import { userIdSchema, type AgentId, type UserId, type AssigneeIdentity } from "@/lib/identity";
import type { AgentTokenTeamScope } from '@/lib/mcp/auth/types';
import { sendDataNewCommentFCM } from "../FCM";
import { IAssignees, IFCMReqBody, ITask, IUser, IUserActor } from "@/models/model";
import prisma from "@/lib/prisma";
import type { Prisma } from "@prisma/client";
import createAssignedActivity, {
  assignmentActivityUserSelect,
} from "../activities/createAssignedActivity";
import checkReminderAndCreateNotification from "../notifications/creation-service/check-reminder_create-notification";
import { shouldSkipSelfAssign } from "../notifications/agentActionRecipients";
import { sendAssignEmail } from "../notifications/sendAssignEmail";
import { taskBaseUri } from "@/utils";
import { isAgentOnBoard } from "@/utils/controllers/agents/boardMembers";
import { validateProjectMemberIds } from "@/lib/mcp/tasks/services";
import { publicAgentSelect } from "@/lib/agents/publicAgent";
import { boardAgentVisibilityWhere } from "@/lib/agents/visibility";
import {
  persistAgentRunTriggerWebhooks,
  persistAgentWebhookEvent,
  publishAgentWebhookDeliveries,
} from "@/lib/agentWebhooks/outbox";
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

export type AssigneeIntent = "assign" | "unassign" | "toggle";

const assigneeAgentSelect = {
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

const assigneesAssign = async (
  currentUser: IUserActor,
  userId: UserId | null | undefined,
  taskId: number,
  agentId?: AgentId,
  agentAssignerId?: AgentId,
  options?: {
    intent?: AssigneeIntent;
    teamScope?: AgentTokenTeamScope | null;
    expectedProjectId?: number;
    expectedSectionId?: number | null;
    allowHumanOverride?: boolean;
  }
) => {
  try {
    const intent: AssigneeIntent = options?.intent ?? "toggle";
    const allowHumanOverride =
      options?.allowHumanOverride ?? !agentAssignerId;
    let assignStatus: "Assigned" | "Unassigned" | "Conflict" = "Assigned";
    let assignmentOutcome:
      | "created"
      | "already-assigned"
      | "already-unassigned"
      | "removed"
      | "stale-task" = "already-assigned";

    const task = await prisma.task.findUnique({
      where: {
        id: taskId,
      },
    });
    if (!task) {
      return { status: 400, json: { message: "Task not found" } };
    }

    let assigneeUserId = userId;
    if (agentId) {
      const isRemoval = intent === "unassign";
      const [agent, onBoard] = await Promise.all([
        prisma.agent.findFirst({
          where: {
            id: agentId,
            ...(isRemoval ? {} : { revokedAt: null }),
            ...boardAgentVisibilityWhere(currentUser.id),
          },
          select: { userId: true },
        }),
        isAgentOnBoard(task.projectId, agentId),
      ]);

      if (!agent || (!onBoard && !isRemoval)) {
        return {
          status: 400,
          json: {
            message:
              "Agent is not a member of this board. Add the agent to the board before assigning.",
          },
        };
      }

      assigneeUserId = userIdSchema.parse(agent.userId);
    }

    if (assigneeUserId == null) {
      return {
        status: 400,
        json: { message: "A user or agent assignee is required." },
      };
    }

    const assigneeInclude = {
      user: {
        select: assignmentActivityUserSelect,
      },
      agent: {
        select: {
          id: true,
          userId: true,
          photoURL: true,
          displayName: true,
        },
      },
      agentAssigner: {
        select: {
          id: true,
          userId: true,
          photoURL: true,
          displayName: true,
        },
      },
    } as const;

    let assigneeWhere:
      | ({ taskId: number } & AssigneeIdentity)
      | {
          taskId: number;
          userId: UserId;
          OR: Array<{ agentId: null } | { agent: { userId: number } }>;
        };
    if (agentId) {
      assigneeWhere = { taskId, agentId };
    } else if (intent === "unassign") {
      assigneeWhere = {
        taskId,
        userId: assigneeUserId,
        OR: [{ agentId: null }, { agent: { userId: currentUser.id } }],
      };
    } else {
      assigneeWhere = { taskId, userId: assigneeUserId, agentId: null };
    }

    const matchingAssignees = await prisma.assignees.findMany({
      where: assigneeWhere,
      include: assigneeInclude,
      relationLoadStrategy: "join",
    });
    const assign = matchingAssignees[0] ?? null;

    const validateUserAssignee = async () => {
      const memberCheck = await validateProjectMemberIds(task.projectId, [assigneeUserId]);
      if (memberCheck.error) {
        return {
          status: memberCheck.error.status,
          json: { message: memberCheck.error.message },
        };
      }

      if (memberCheck.invalidIds.length > 0) {
        return {
          status: 400,
          json: {
            message: `User ${assigneeUserId} is not a member of this project and cannot be assigned.`,
          },
        };
      }

      return null;
    };

    const needsCreate = !assign && intent !== "unassign";
    const notSelf = agentId
      ? agentId !== agentAssignerId
      : !shouldSkipSelfAssign(assigneeUserId, currentUser.id, agentAssignerId);
    const willCreateAssignee = !agentId && needsCreate;
    const willNotify = needsCreate
      ? notSelf
      : !!assign && intent !== "assign" && currentUser.id !== assigneeUserId;
    const [validationError, devices] = await Promise.all([
      willCreateAssignee ? validateUserAssignee() : null,
      willNotify
        ? prisma.subscribedDevices.findMany({
            where: { userId: assigneeUserId },
            include: { user: true },
            relationLoadStrategy: "join",
          })
        : Promise.resolve([]),
    ]);
    if (validationError) return validationError;

    const afterAppDomain = `${taskBaseUri}project-${task.projectId}/${task.uniqueIndex}`;
    const props = {
      afterAppDomain,
      devices,
      taskId,
      userId: assigneeUserId,
      task,
      currentUser,
      agentId,
      agentAssignerId,
      expectedProjectId: options?.expectedProjectId,
      teamScope: options?.teamScope,
      expectedSectionId: options?.expectedSectionId,
      allowHumanOverride,
      allowNonNormalLeaseAdoption: intent === "unassign",
    };

    let activityCommentIds: number[] = [];

    if (intent === "assign") {
      if (!assign) {
        const result = await createAssignee({
          ...props,
          assigneeIntent: "Assigned",
          expectedProjectId: options?.expectedProjectId ?? task.projectId,
          expectedSectionId: options?.expectedSectionId ?? task.sectionId,
        });
        assignmentOutcome = result.outcome;
        assignStatus = result.outcome === "stale-task" ? "Conflict" : "Assigned";
        if (
          result.outcome === "created" &&
          typeof (result as { activityCommentId?: number | null }).activityCommentId ===
            "number" &&
          Number.isSafeInteger(
            (result as { activityCommentId?: number | null }).activityCommentId,
          ) &&
          ((result as { activityCommentId?: number | null }).activityCommentId as number) >
            0
        ) {
          activityCommentIds = [
            (result as { activityCommentId?: number | null })
              .activityCommentId as number,
          ];
        }
      } else {
        assignStatus = "Assigned";
      }
    } else if (intent === "unassign") {
      assignStatus = "Unassigned";
      if (agentId) {
        if (assign) {
          const removalOutcome = await removeAssignee({
            ...props,
            assign,
            assigneeIntent: "Unassigned",
          });
          activityCommentIds = removalOutcome.activityCommentIds;
          assignmentOutcome = removalOutcome.outcome;
          if (removalOutcome.outcome === "stale-task") {
            assignStatus = "Conflict";
          }
        } else {
          assignmentOutcome = "already-unassigned";
        }
      } else {
        const removalOutcome = await removeMatchingAssignees({
          ...props,
          assigns: matchingAssignees,
          assigneeIntent: "Unassigned",
        });
        activityCommentIds = removalOutcome.activityCommentIds;
        assignmentOutcome = removalOutcome.outcome;
        if (removalOutcome.outcome === "stale-task") {
          assignStatus = "Conflict";
        }
      }
    } else {
      if (!assign) {
        assignStatus = "Assigned";
        const result = await createAssignee({
          ...props,
          assigneeIntent: "Assigned",
          expectedProjectId: options?.expectedProjectId ?? task.projectId,
          expectedSectionId: options?.expectedSectionId ?? task.sectionId,
        });
        assignmentOutcome = result.outcome;
        if (
          result.outcome === "created" &&
          typeof (result as { activityCommentId?: number | null }).activityCommentId ===
            "number" &&
          Number.isSafeInteger(
            (result as { activityCommentId?: number | null }).activityCommentId,
          ) &&
          ((result as { activityCommentId?: number | null }).activityCommentId as number) >
            0
        ) {
          activityCommentIds = [
            (result as { activityCommentId?: number | null })
              .activityCommentId as number,
          ];
        }
      } else {
        assignStatus = "Unassigned";
        const removalOutcome = await removeAssignee({
          ...props,
          assign,
          assigneeIntent: "Unassigned",
        });
        activityCommentIds = removalOutcome.activityCommentIds;
        assignmentOutcome = removalOutcome.outcome;
        if (removalOutcome.outcome === "stale-task") {
          assignStatus = "Conflict";
        }
      }
    }

    if (assignmentOutcome === "stale-task") {
      return {
        status: 409,
        json: {
          message: "Task changed before the assignment could be applied.",
          assignStatus: "Conflict" as const,
          assignmentOutcome,
        },
      };
    }

    const assignees = await prisma.assignees.findMany({
      where: {
        taskId: taskId,
        OR: [
          { agentId: null },
          { agent: boardAgentVisibilityWhere(currentUser.id) },
        ],
      },
      include: {
        user: true,
        agent: { select: publicAgentSelect },
      },
      relationLoadStrategy: "join",
    });

    return {
      status: 200,
      json: { body: assignees, assignStatus, assignmentOutcome, activityCommentIds },
    };
  } catch (error) {
    if (error instanceof AgentMutationLeaseConflictError) {
      return { status: 409, json: { message: error.message } };
    }
    console.error("🚀 ~ assigneesAssign ~ error:", error);
    return { status: 500, json: { message: "Internal server error" } };
  }
};

export default assigneesAssign;

interface ICreateAssigneeProps {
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
const createAssignee = async ({
  afterAppDomain,
  devices,
  taskId,
  userId,
  task,
  currentUser,
  agentId,
  agentAssignerId,
  assigneeIntent,
  expectedProjectId,
  expectedSectionId,
  allowHumanOverride,
  teamScope,
}: ICreateAssigneeProps) => {
  const assigneeIdentity: AssigneeIdentity = agentId
    ? { agentId }
    : { userId, agentId: null };
  let result;
  try {
    result = await prisma.$transaction(async (tx) => {
    await assertAgentAssignmentChangeAllowed(
      tx,
      taskId,
      agentAssignerId,
      currentUser.id,
      { allowHumanOverride, teamScope }
    );

    const existingIdentity: AssigneeIdentity = agentId
      ? { agentId }
      : { userId, agentId: null };

    const existing = await tx.assignees.findFirst({
      where: {
        taskId,
        ...existingIdentity,
      },
      select: { id: true },
    });
    if (existing) {
      return {
        assign: existing,
        outcome: "already-assigned" as const,
        webhookDeliveryIds: [],
        boardWebhookDeliveryIds: [],
      };
    }

    if (expectedProjectId !== undefined || expectedSectionId !== undefined) {
      const currentTask = await tx.task.findUnique({
        where: { id: taskId },
        select: { projectId: true, sectionId: true, status: true },
      });
      if (
        !currentTask ||
        currentTask.status !== "Normal" ||
        (expectedProjectId !== undefined &&
          currentTask.projectId !== expectedProjectId) ||
        (expectedSectionId !== undefined &&
          currentTask.sectionId !== expectedSectionId)
      ) {
        return {
          assign: null,
          outcome: "stale-task" as const,
          webhookDeliveryIds: [],
          boardWebhookDeliveryIds: [],
        };
      }
    }

    if (allowHumanOverride) {
      await cancelAgentMutationLeaseForHumanOverride(tx, taskId, currentUser.id);
    }
    const assign = await tx.assignees.create({
      data: {
        assignerId: currentUser.id,
        taskId,
        userId,
        agentId,
        agentAssignerId,
      },
      include: {
        user: {
          select: assignmentActivityUserSelect,
        },
        agent: {
          select: assigneeAgentSelect,
        },
        agentAssigner: {
          select: assigneeAgentSelect,
        },
      },
      relationLoadStrategy: "join",
    });
    const follower = await tx.follower.findFirst({
      where: { userId, taskId },
      select: { id: true },
    });

    if (follower) {
      await tx.follower.delete({ where: { id: follower.id } });
    }

    const webhookDeliveryIds = agentId
      ? await persistAgentRunTriggerWebhooks(tx, {
          event: "task.assigned",
          agentId,
          projectId: task.projectId,
          taskId,
          ticketNumber: task.ticketNumber,
          taskTitle: task.title,
          actor: {
            userId: currentUser.id,
            agentId: agentAssignerId ?? null,
            displayName:
              assign.agentAssigner?.displayName?.trim() ||
              currentUser.displayName?.trim() ||
              "Hypertask user",
          },
        })
      : [];
    const assignedEvent: WebhookDelivery = {
      event: "task.assigned",
      data: {
        task: {
          id: taskId,
          ticketNumber: task.ticketNumber,
          projectId: task.projectId,
          title: task.title,
        },
        action: "assigned",
        assignee: { userId, agentId: agentId ?? null },
        actor: { userId: currentUser.id, agentId: agentAssignerId ?? null },
      },
    };
    const boardWebhookDeliveryIds = await persistBoardWebhookEvent(
      tx,
      task.projectId,
      assignedEvent,
    );
    return {
      assign,
      outcome: "created" as const,
      webhookDeliveryIds,
      boardWebhookDeliveryIds,
    };
  });
  } catch (error) {
    if (isAssigneeUniqueIndexError(error)) {
      const winner = await prisma.assignees.findFirst({
        where: { taskId, ...assigneeIdentity },
        select: { id: true },
      });
      if (winner) {
        return {
          assign: null,
          outcome: "already-assigned" as const,
          webhookDeliveryIds: [],
          boardWebhookDeliveryIds: [],
        };
      }
    }
    throw error;
  }
  if (result.outcome !== "created" || !result.assign) return result;
  const assign = result.assign;

  const isSelfAssign =
    !agentId && shouldSkipSelfAssign(userId, currentUser.id, agentAssignerId);
  const isAgentSelfAssign = !!agentId && agentId === agentAssignerId;
  const [activityCommentId, notificationCreated] = await Promise.all([
    createAssignedActivity({
      taskId: taskId,
      updatedStatus: "Assigned",
      toUser: {
        userId: userId,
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
    }),
    !isSelfAssign && !isAgentSelfAssign
      ? checkReminderAndCreateNotification(
          userId,
          task.projectId,
          taskId,
          {
            assignId: assign.id,
            userId: userId,
            taskId: taskId,
            projectId: task.projectId,
            type: "Assigned",
            fromUserId: currentUser.id,
            ...(agentAssignerId ? { fromAgentId: agentAssignerId } : {}),
            ...(agentId ? { agentId: agentId } : {}),
          }
        )
      : Promise.resolve(null),
    publishAgentWebhookDeliveries(result.webhookDeliveryIds),
    publishBoardWebhookDeliveries(result.boardWebhookDeliveryIds),
  ]);

  if (!isSelfAssign && !isAgentSelfAssign) {
    let displayName: string = currentUser.displayName ?? "User";
    if (agentAssignerId) {
      const name = assign.agentAssigner?.displayName ?? (await prisma.agent.findUnique({
        where: { id: agentAssignerId },
        select: { displayName: true },
      }))?.displayName;
      displayName = `${name} (Agent)`;
    }

    if (notificationCreated) {
      const body: IFCMReqBody = {
        type: "newAssignee",
        notificationTitle: `${displayName} assigned you a task`,
        notificationBody: task.title,
        devices: devices,
        payload: assign.user,
        taskId,
        taskTitle: task.title,
        afterAppDomain: afterAppDomain,
      };
  
      await sendDataNewCommentFCM(body);
  
      sendAssignEmail(
        displayName,
        task.title,
        afterAppDomain,
        assigneeIntent,
        assign.user.email,
        task.id
      );
    }
  }
  return { ...result, activityCommentId };
};

interface IRemoveAssigneeProps extends ICreateAssigneeProps {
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

interface IRemoveMatchingAssigneesProps extends ICreateAssigneeProps {
  skipNotificationCleanup?: boolean;
  assigns: IRemoveAssigneeProps["assign"][];
  agentIds?: AgentId[];
}

export const removeMatchingAssignees = async ({
  afterAppDomain,
  devices,
  taskId,
  userId,
  task,
  currentUser,
  agentAssignerId,
  assigns: _assigns,
  agentIds,
  assigneeIntent,
  skipNotificationCleanup,
  expectedProjectId,
  expectedSectionId,
  allowHumanOverride,
  teamScope,
  allowNonNormalLeaseAdoption,
}: IRemoveMatchingAssigneesProps) => {
  const removal = await prisma.$transaction(async (tx) => {
    await assertAgentAssignmentChangeAllowed(
      tx,
      taskId,
      agentAssignerId,
      currentUser.id,
      { allowHumanOverride, allowNonNormalLeaseAdoption, teamScope }
    );
    if (expectedProjectId !== undefined || expectedSectionId !== undefined) {
      const currentTask = await tx.task.findUnique({
        where: { id: taskId },
        select: { projectId: true, sectionId: true, status: true },
      });
      if (
        !currentTask ||
        (expectedProjectId !== undefined &&
          currentTask.projectId !== expectedProjectId) ||
        (expectedSectionId !== undefined &&
          currentTask.sectionId !== expectedSectionId)
      ) {
        return {
          removed: [] as IRemoveAssigneeProps["assign"][],
          staleTask: true as const,
          agentWebhookDeliveryIds: [] as (string | null)[],
          boardWebhookDeliveryIds: [] as string[],
        };
      }
    }

    const liveAssigns = await tx.assignees.findMany({
      where: agentIds ? {
        taskId,
        agentId: { in: agentIds },
        agent: boardAgentVisibilityWhere(currentUser.id),
      } : {
        taskId,
        userId,
        OR: [{ agentId: null }, { agent: { userId: currentUser.id } }],
      },
      include: {
        user: {
          select: assignmentActivityUserSelect,
        },
        agent: {
          select: assigneeAgentSelect,
        },
        agentAssigner: {
          select: assigneeAgentSelect,
        },
      },
      relationLoadStrategy: "join",
    });
    if (liveAssigns.length === 0) {
      return {
        removed: [] as IRemoveAssigneeProps["assign"][],
        agentWebhookDeliveryIds: [] as (string | null)[],
        boardWebhookDeliveryIds: [] as string[],
      };
    }

    if (allowHumanOverride) {
      await cancelAgentMutationLeaseForHumanOverride(tx, taskId, currentUser.id);
    }
    await tx.assignees.deleteMany({
      where: { id: { in: liveAssigns.map(({ id }) => id) } },
    });

    const agentWebhookDeliveryIds: (string | null)[] = [];
    const boardWebhookDeliveryIds: string[] = [];
    for (const assign of liveAssigns) {
      agentWebhookDeliveryIds.push(
        assign.agentId
          ? await persistAgentWebhookEvent(tx, {
              event: "task.unassigned",
              agentId: assign.agentId,
              projectId: task.projectId,
              taskId,
              ticketNumber: task.ticketNumber,
              taskTitle: task.title,
              actor: {
                userId: currentUser.id,
                agentId: agentAssignerId ?? null,
                displayName:
                  assign.agentAssigner?.displayName?.trim() ||
                  currentUser.displayName?.trim() ||
                  "Hypertask user",
              },
            })
          : null
      );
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
          assignee: { userId: assign.userId, agentId: assign.agentId ?? null },
          actor: { userId: currentUser.id, agentId: agentAssignerId ?? null },
        },
      };
      boardWebhookDeliveryIds.push(
        ...(await persistBoardWebhookEvent(tx, task.projectId, unassignedEvent))
      );
    }

    return { removed: liveAssigns, agentWebhookDeliveryIds, boardWebhookDeliveryIds };
  });

  if ("staleTask" in removal && removal.staleTask) {
    return { outcome: "stale-task" as const, activityCommentIds: [] as number[] };
  }
  if (removal.removed.length === 0) {
    return {
      outcome: "already-unassigned" as const,
      activityCommentIds: [] as number[],
    };
  }

  await Promise.all([
    publishAgentWebhookDeliveries(removal.agentWebhookDeliveryIds),
    publishBoardWebhookDeliveries(removal.boardWebhookDeliveryIds),
  ]);

  const activityCommentIds: number[] = [];
  for (const assign of removal.removed) {
    try {
      const activityCommentId = await finishRemovingAssignee({
        afterAppDomain,
        devices: agentIds ? await prisma.subscribedDevices.findMany({ where: { userId: assign.userId }, include: { user: true }, relationLoadStrategy: "join" }) : devices,
        taskId,
        userId: userIdSchema.parse(assign.userId),
        task,
        currentUser,
        agentAssignerId,
        assign,
        assigneeIntent,
        skipNotificationCleanup,
        expectedProjectId,
        expectedSectionId,
        allowHumanOverride,
        teamScope,
      });
      if (activityCommentId != null) activityCommentIds.push(activityCommentId);
    } catch (error) {
      if (!agentIds) throw error;
      console.warn(`Failed to finish removal side effects for task ${taskId}`, error);
    }
  }
  return { outcome: "removed" as const, activityCommentIds };
};

const removeAssignee = async ({
  afterAppDomain,
  devices,
  taskId,
  userId,
  task,
  currentUser,
  agentAssignerId,
  assign,
  assigneeIntent,
  skipNotificationCleanup,
  expectedProjectId,
  expectedSectionId,
  allowHumanOverride,
  teamScope,
  allowNonNormalLeaseAdoption,
}: IRemoveAssigneeProps) => {
  const removal = await prisma.$transaction(async (tx) => {
    await assertAgentAssignmentChangeAllowed(
      tx,
      taskId,
      agentAssignerId,
      currentUser.id,
      { allowHumanOverride, allowNonNormalLeaseAdoption, teamScope }
    );
    if (expectedProjectId !== undefined || expectedSectionId !== undefined) {
      const currentTask = await tx.task.findUnique({
        where: { id: taskId },
        select: { projectId: true, sectionId: true, status: true },
      });
      if (
        !currentTask ||
        (expectedProjectId !== undefined &&
          currentTask.projectId !== expectedProjectId) ||
        (expectedSectionId !== undefined &&
          currentTask.sectionId !== expectedSectionId)
      ) {
        return {
          removed: false,
          staleTask: true,
          webhookDeliveryId: null,
          boardWebhookDeliveryIds: [] as string[],
        };
      }
    }
    const current = await tx.assignees.findMany({
      where: {
        taskId,
        userId,
        agentId: assign.agentId ?? null,
      },
      select: { id: true },
    });
    if (!current.some(({ id }) => id === assign.id)) {
      return {
        removed: false,
        webhookDeliveryId: null,
        boardWebhookDeliveryIds: [] as string[],
      };
    }
    if (allowHumanOverride) {
      await cancelAgentMutationLeaseForHumanOverride(tx, taskId, currentUser.id);
    }
    await tx.assignees.deleteMany({
      where: { id: { in: current.map(({ id }) => id) } },
    });
    const webhookDeliveryId = assign.agentId
      ? await persistAgentWebhookEvent(tx, {
          event: "task.unassigned",
          agentId: assign.agentId,
          projectId: task.projectId,
          taskId,
          ticketNumber: task.ticketNumber,
          taskTitle: task.title,
          actor: {
            userId: currentUser.id,
            agentId: agentAssignerId ?? null,
            displayName:
              assign.agentAssigner?.displayName?.trim() ||
              currentUser.displayName?.trim() ||
              "Hypertask user",
          },
        })
      : null;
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
        assignee: { userId, agentId: assign.agentId ?? null },
        actor: { userId: currentUser.id, agentId: agentAssignerId ?? null },
      },
    };
    const boardWebhookDeliveryIds = await persistBoardWebhookEvent(
      tx,
      task.projectId,
      unassignedEvent,
    );
    return { removed: true, webhookDeliveryId, boardWebhookDeliveryIds };
  });
  if ("staleTask" in removal && removal.staleTask) {
    return { outcome: "stale-task" as const, activityCommentIds: [] as number[] };
  }
  if (!removal.removed) {
    return {
      outcome: "already-unassigned" as const,
      activityCommentIds: [] as number[],
    };
  }
  await publishAgentWebhookDeliveries([removal.webhookDeliveryId]);
  await publishBoardWebhookDeliveries(removal.boardWebhookDeliveryIds);

  const activityCommentId = await finishRemovingAssignee({
    afterAppDomain,
    devices,
    taskId,
    userId,
    task,
    currentUser,
    agentAssignerId,
    assign,
    assigneeIntent,
    skipNotificationCleanup,
    expectedProjectId,
    expectedSectionId,
    allowHumanOverride,
    teamScope,
  });
  return {
    outcome: "removed" as const,
    activityCommentIds:
      activityCommentId != null ? [activityCommentId] : ([] as number[]),
  };
};

const finishRemovingAssignee = async ({
  afterAppDomain,
  devices,
  taskId,
  userId,
  task,
  currentUser,
  agentAssignerId,
  assign,
  assigneeIntent,
  skipNotificationCleanup,
}: IRemoveAssigneeProps) => {
  const activityCommentId = await createAssignedActivity({
    taskId: taskId,
    updatedStatus: "Unassigned",
    toUser: {
      userId: userId,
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

  if (!skipNotificationCleanup) {
    await prisma.notification.deleteMany({
      where: {
        type: "Assigned",
        taskId: taskId,
        userId: userId,
        agentId: assign.agentId ?? null,
      },
    });
  }

  const projectMuted = currentUser.id !== userId
    ? await import("@/utils/controllers/notifications/projectMute").then(
      ({ isProjectMuted }) => isProjectMuted(userId, task.projectId),
    )
    : false;

  if (currentUser.id !== userId && !projectMuted) {
    let displayName: string = currentUser.displayName ?? "User";
    if (agentAssignerId) {
      const agent = await prisma.agent.findUnique({
        where: {
          id: agentAssignerId,
        },
        select: {
          displayName: true,
        },
      });
      displayName = `${agent?.displayName} (Agent)`;
    }

    const body: IFCMReqBody = {
      type: "removeAssignee",
      notificationTitle: `${displayName} unassigned you`,
      notificationBody: task.title,
      devices: devices,
      payload: { id: assign.id },
      taskId,
      taskTitle: task.title,
      afterAppDomain: afterAppDomain,
    };

    await sendDataNewCommentFCM(body);

    sendAssignEmail(
      displayName,
      task.title,
      afterAppDomain,
      assigneeIntent,
      assign.user.email,
      task.id
    );
  }
  return activityCommentId;
};

export const clearHumanAssignees = async (
  currentUser: {
    id: number;
    email: string;
    displayName?: string | null;
    photoURL?: string | null;
  },
  taskId: number,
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
                relationLoadStrategy: "join",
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
                relationLoadStrategy: "join",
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
          relationLoadStrategy: "join",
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
