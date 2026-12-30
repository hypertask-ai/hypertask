import { userIdSchema, type AgentId, type UserId, type AssigneeIdentity } from "@/lib/identity";
import type { AgentId as LeaseAgentId, TaskId, UserId as LeaseUserId } from "@/lib/ids";
import type { AgentTokenTeamScope } from '@/lib/mcp/auth/types';
import { sendDataNewCommentFCM } from "../FCM";
import { IUser, IUserActor } from "@/models/model";
import prisma from "@/lib/prisma";
import { HTPR_11154_MERGE_ASSIGNEE_REMOVERS_FLAG, isFeatureEnabled } from "@/lib/flags";
import { assigneeInclude, assigneeRemovalWhere, type AssigneeRemovalTarget, type AssigneeRow } from "./assigneeRows";
import {
  assignedNotificationPayload, assignerDisplayName, assignmentPushBody, createdActivityCommentIds, findAssigneeDevices,
  isAssigneeUniqueIndexError, recordAssignmentActivity, skippedAssignment, skippedRemoval, waitBeforeTransactionRetry,
  type AssigneeIntent, type AssignmentOutcome,
} from "./assignmentDetails";
import {
  isAssignmentTaskStale,
  persistAssignedWebhooks,
  persistUnassignedWebhooks,
  type ICreateAssigneeProps,
} from "./assignmentTransaction";
import checkReminderAndCreateNotification from "../notifications/creation-service/check-reminder_create-notification";
import { shouldSkipSelfAssign } from "../notifications/agentActionRecipients";
import { sendAssignEmail } from "../notifications/sendAssignEmail";
import { taskBaseUri } from "@/utils";
import { isAgentOnBoard } from "@/utils/controllers/agents/boardMembers";
import { validateProjectMemberIds } from "@/lib/mcp/tasks/services";
import { publicAgentSelect } from "@/lib/agents/publicAgent";
import { boardAgentVisibilityWhere } from "@/lib/agents/visibility";
import { publishAgentWebhookDeliveries } from "@/lib/agentWebhooks/outbox";
import { publishBoardWebhookDeliveries } from "@/lib/mcp/webhooks/outbox";
import {
  AgentMutationLeaseConflictError,
  assertAgentAssignmentChangeAllowed,
  cancelAgentMutationLeaseForHumanOverride,
} from "@/lib/mcp/tasks/agentMutationFence";

export { isAssigneeUniqueIndexError };
export type { AssigneeIntent };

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
    let assignStatus: "Assigned" | "Unassigned" = "Assigned";
    let assignmentOutcome: AssignmentOutcome = "already-assigned";

    const isRemoval = intent === "unassign";
    const [taskRead, agentRead] = await Promise.allSettled([
      (async () => prisma.task.findUnique({
        where: { id: taskId },
        omit: { descriptionJson: true, description: true },
      }))(),
      (async () => agentId
        ? prisma.agent.findFirst({
            where: {
              id: agentId,
              ...(isRemoval ? {} : { revokedAt: null }),
              ...boardAgentVisibilityWhere(currentUser.id as LeaseUserId),
            },
            select: { userId: true },
          })
        : null)(),
    ]);
    if (taskRead.status === "rejected") throw taskRead.reason;
    const task = taskRead.value;
    if (!task) {
      return { status: 400, json: { message: "Task not found" } };
    }

    let assigneeUserId = userId;
    if (agentId) {
      if (agentRead.status === "rejected") throw agentRead.reason;
      const agent = agentRead.value;
      if (!agent || (!isRemoval && !(await isAgentOnBoard(task.projectId, agentId)))) {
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
      include: assigneeInclude, relationLoadStrategy: "join",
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
      willNotify ? findAssigneeDevices(assigneeUserId) : Promise.resolve([]),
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

    if (intent !== "unassign") {
      if (!assign) {
        const result = await createAssignee({
          ...props,
          assigneeIntent: "Assigned",
          expectedProjectId: options?.expectedProjectId ?? task.projectId,
          expectedSectionId: options?.expectedSectionId ?? task.sectionId,
        });
        assignmentOutcome = result.outcome;
        activityCommentIds = createdActivityCommentIds(result);
      } else if (intent === "toggle") {
        assignStatus = "Unassigned";
        const removalOutcome = await removeAssigneeRow({
          ...props,
          assign,
          assigneeIntent: "Unassigned",
        });
        activityCommentIds = removalOutcome.activityCommentIds;
        assignmentOutcome = removalOutcome.outcome;
      }
    } else {
      assignStatus = "Unassigned";
      if (agentId) {
        if (assign) {
          const removalOutcome = await removeAssigneeRow({
            ...props,
            assign,
            assigneeIntent: "Unassigned",
          });
          activityCommentIds = removalOutcome.activityCommentIds;
          assignmentOutcome = removalOutcome.outcome;
        } else {
          assignmentOutcome = "already-unassigned";
        }
      } else {
        const removalOutcome = await removeMatchingAssignees({
          ...props,
          target: { kind: "person-and-own-agents" },
          assigneeIntent: "Unassigned",
        });
        activityCommentIds = removalOutcome.activityCommentIds;
        assignmentOutcome = removalOutcome.outcome;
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
          { agent: boardAgentVisibilityWhere(currentUser.id as LeaseUserId) },
        ],
      },
      include: {
        user: true,
        agent: { select: publicAgentSelect },
      }, relationLoadStrategy: "join",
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
      taskId as TaskId,
      agentAssignerId as string | undefined as LeaseAgentId | undefined,
      currentUser.id as LeaseUserId,
      { allowHumanOverride, teamScope }
    );

    const existing = await tx.assignees.findFirst({
      where: {
        taskId,
        ...assigneeIdentity,
      },
      select: { id: true },
    });
    if (existing) return skippedAssignment("already-assigned", existing);

    if (await isAssignmentTaskStale(tx, { taskId, expectedProjectId, expectedSectionId, requireNormal: true })) {
      return skippedAssignment("stale-task", null);
    }

    if (allowHumanOverride) {
      await cancelAgentMutationLeaseForHumanOverride(tx, taskId as TaskId, currentUser.id as LeaseUserId);
    }
    const assign = await tx.assignees.create({
      data: {
        assignerId: currentUser.id,
        taskId,
        userId,
        agentId,
        agentAssignerId,
      },
      include: assigneeInclude, relationLoadStrategy: "join",
    });
    const follower = await tx.follower.findFirst({
      where: { userId, taskId },
      select: { id: true },
    });

    if (follower) {
      await tx.follower.delete({ where: { id: follower.id } });
    }

    const { webhookDeliveryIds, boardWebhookDeliveryIds } =
      await persistAssignedWebhooks(tx, { task, taskId, userId, agentId, assign, currentUser, agentAssignerId });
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
      if (winner) return skippedAssignment("already-assigned", null);
    }
    throw error;
  }
  if (result.outcome !== "created" || !result.assign) return result;
  const assign = result.assign;

  const isSelfAssign =
    !agentId && shouldSkipSelfAssign(userId, currentUser.id, agentAssignerId);
  const isAgentSelfAssign = !!agentId && agentId === agentAssignerId;
  const [activityCommentId, notificationCreated] = await Promise.all([
    recordAssignmentActivity({ taskId, userId, updatedStatus: "Assigned", currentUser, assign }),
    !isSelfAssign && !isAgentSelfAssign
      ? checkReminderAndCreateNotification(
          userId,
          task.projectId,
          taskId,
          assignedNotificationPayload({ task, taskId, userId, currentUser, agentId, agentAssignerId }, assign.id),
        )
      : Promise.resolve(null),
    publishAgentWebhookDeliveries(result.webhookDeliveryIds),
    publishBoardWebhookDeliveries(result.boardWebhookDeliveryIds),
  ]);

  if (!isSelfAssign && !isAgentSelfAssign) {
    const displayName = await assignerDisplayName(currentUser, agentAssignerId, assign.agentAssigner?.displayName);

    if (notificationCreated) {
      await sendDataNewCommentFCM(assignmentPushBody({
        type: "newAssignee",
        notificationTitle: `${displayName} assigned you a task`,
        payload: assign.user,
        task, taskId, devices, afterAppDomain,
      }));
  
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
  assign: AssigneeRow;
}

interface IRemoveMatchingAssigneesProps extends ICreateAssigneeProps {
  target: AssigneeRemovalTarget;
}

export const removeMatchingAssignees = async ({
  afterAppDomain,
  devices,
  taskId,
  userId,
  task,
  currentUser,
  agentAssignerId,
  target,
  assigneeIntent,
  expectedProjectId,
  expectedSectionId,
  allowHumanOverride,
  teamScope,
  allowNonNormalLeaseAdoption,
}: IRemoveMatchingAssigneesProps) => {
  const removal = await prisma.$transaction(async (tx) => {
    await assertAgentAssignmentChangeAllowed(
      tx,
      taskId as TaskId,
      agentAssignerId as string | undefined as LeaseAgentId | undefined,
      currentUser.id as LeaseUserId,
      { allowHumanOverride, allowNonNormalLeaseAdoption, teamScope }
    );
    if (await isAssignmentTaskStale(tx, { taskId, expectedProjectId, expectedSectionId })) {
      return {
        removed: [] as IRemoveAssigneeProps["assign"][],
        staleTask: true as const,
        agentWebhookDeliveryIds: [] as (string | null)[],
        boardWebhookDeliveryIds: [] as string[],
      };
    }

    const liveAssigns = await tx.assignees.findMany({
      where: assigneeRemovalWhere(target, { taskId, userId, currentUserId: currentUser.id }),
      include: assigneeInclude, relationLoadStrategy: "join",
    });
    if (liveAssigns.length === 0) {
      return {
        removed: [] as IRemoveAssigneeProps["assign"][],
        agentWebhookDeliveryIds: [] as (string | null)[],
        boardWebhookDeliveryIds: [] as string[],
      };
    }

    if (allowHumanOverride) {
      await cancelAgentMutationLeaseForHumanOverride(tx, taskId as TaskId, currentUser.id as LeaseUserId);
    }
    await tx.assignees.deleteMany({
      where: { id: { in: liveAssigns.map(({ id }) => id) } },
    });

    const agentWebhookDeliveryIds: (string | null)[] = [];
    const boardWebhookDeliveryIds: string[] = [];
    for (const assign of liveAssigns) {
      const deliveries = await persistUnassignedWebhooks(tx, {
        task,
        taskId,
        userId: assign.userId,
        assign,
        currentUser,
        agentAssignerId,
      });
      agentWebhookDeliveryIds.push(deliveries.agentWebhookDeliveryId);
      boardWebhookDeliveryIds.push(...deliveries.boardWebhookDeliveryIds);
    }

    return { removed: liveAssigns, agentWebhookDeliveryIds, boardWebhookDeliveryIds };
  });

  if ("staleTask" in removal && removal.staleTask) return skippedRemoval("stale-task");
  if (removal.removed.length === 0) return skippedRemoval("already-unassigned");

  await Promise.all([
    publishAgentWebhookDeliveries(removal.agentWebhookDeliveryIds),
    publishBoardWebhookDeliveries(removal.boardWebhookDeliveryIds),
  ]);

  const activityCommentIds: number[] = [];
  for (const assign of removal.removed) {
    try {
      const activityCommentId = await finishRemovingAssignee({
        afterAppDomain,
        devices: target.kind === "agents" ? await findAssigneeDevices(assign.userId) : devices,
        taskId,
        userId: userIdSchema.parse(assign.userId),
        task,
        currentUser,
        agentAssignerId,
        assign,
        assigneeIntent,
      });
      if (activityCommentId != null) activityCommentIds.push(activityCommentId);
    } catch (error) {
      if (target.kind !== "agents") throw error;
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
      taskId as TaskId,
      agentAssignerId as string | undefined as LeaseAgentId | undefined,
      currentUser.id as LeaseUserId,
      { allowHumanOverride, allowNonNormalLeaseAdoption, teamScope }
    );
    if (await isAssignmentTaskStale(tx, { taskId, expectedProjectId, expectedSectionId })) {
      return {
        removed: false,
        staleTask: true,
        webhookDeliveryId: null,
        boardWebhookDeliveryIds: [] as string[],
      };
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
      await cancelAgentMutationLeaseForHumanOverride(tx, taskId as TaskId, currentUser.id as LeaseUserId);
    }
    await tx.assignees.deleteMany({
      where: { id: { in: current.map(({ id }) => id) } },
    });
    const { agentWebhookDeliveryId, boardWebhookDeliveryIds } =
      await persistUnassignedWebhooks(tx, { task, taskId, userId, assign, currentUser, agentAssignerId });
    return { removed: true, webhookDeliveryId: agentWebhookDeliveryId, boardWebhookDeliveryIds };
  });
  if ("staleTask" in removal && removal.staleTask) return skippedRemoval("stale-task");
  if (!removal.removed) return skippedRemoval("already-unassigned");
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

const removeAssigneeRow = async (props: IRemoveAssigneeProps) => {
  if (await isFeatureEnabled(HTPR_11154_MERGE_ASSIGNEE_REMOVERS_FLAG, props.currentUser.id)) {
    const { assign: row, ...rest } = props;
    return removeMatchingAssignees({ ...rest, target: { kind: "row", row } });
  }
  return removeAssignee(props);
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
  const activityCommentId = await recordAssignmentActivity({
    taskId, userId, updatedStatus: "Unassigned", currentUser, assign,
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
    const displayName = await assignerDisplayName(currentUser, agentAssignerId);

    await sendDataNewCommentFCM(assignmentPushBody({
      type: "removeAssignee",
      notificationTitle: `${displayName} unassigned you`,
      payload: { id: assign.id },
      task, taskId, devices, afterAppDomain,
    }));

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
    const task = await prisma.task.findUnique({
      where: { id: taskId },
      omit: { descriptionJson: true, description: true },
    });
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
                taskId as TaskId,
                agentAssignerId as string | undefined as LeaseAgentId | undefined,
                currentUser.id as LeaseUserId,
                { allowHumanOverride: !agentAssignerId, teamScope }
              );
              const current = await tx.assignees.findMany({
                where: { taskId, agentId: null },
                include: assigneeInclude, relationLoadStrategy: "join",
              });
              if (current.length > 0 && !agentAssignerId) {
                await cancelAgentMutationLeaseForHumanOverride(
                  tx,
                  taskId as TaskId,
                  currentUser.id as LeaseUserId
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
                const deliveries = await persistUnassignedWebhooks(tx, {
                  task,
                  taskId,
                  userId: removedUserId,
                  assign: { agentId: null, agentAssigner: null },
                  currentUser: actor,
                  agentAssignerId,
                });
                boardWebhookDeliveryIds.push(...deliveries.boardWebhookDeliveryIds);
              }
              const remaining = await tx.assignees.findMany({
                where: { taskId },
                include: {
                  user: true,
                  agent: { select: publicAgentSelect },
                }, relationLoadStrategy: "join",
              });
              return { removed: current, remaining, boardWebhookDeliveryIds };
            },
            { isolationLevel: "Serializable" }
          );
        } catch (transactionError) {
          await waitBeforeTransactionRetry(transactionError, attempt, 3);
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
        const devices = await findAssigneeDevices(assign.userId);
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
