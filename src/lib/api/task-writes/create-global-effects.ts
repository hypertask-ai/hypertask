import { Prisma } from "@prisma/client";
import type { IAgent, IEstimate, ITask, IUser, IPriority } from "@/models/model";
import type { ITaskAssignedActivity, ITaskEstimateActivity, ITaskPriorityActivity } from "@/models/ActivityModels";
import { waitUntil } from "@vercel/functions";
import type { AgentId, CommentId, ProjectId, TaskId, UserId } from "@/lib/ids";
import type { AgentWebhookActorInput } from "@/lib/agentWebhooks/outbox";
import prisma from "@/lib/prisma";
import { assignmentActivityUserSelect } from "@/utils/controllers/activities/createAssignedActivity";

type TaskCreatedGlobally = Prisma.TaskGetPayload<{
  include: { project: true; parentTask: true; description_: true };
}> & { id: TaskId };

type NormalizedTaskAssignee = {
  userId: UserId;
  agentId?: AgentId;
};

const isAgentAssignee = (assignee: IUser | IAgent): assignee is IAgent =>
  typeof assignee.id === "string";

async function getActiveAgentOwnerId(rawId: string): Promise<UserId | null> {
  const agent = await prisma.agent.findFirst({
    where: { id: rawId, revokedAt: null },
    select: { userId: true },
  });
  return (agent?.userId as UserId | undefined) ?? null;
}

function schedulePostCreateWork({
  task,
  userId,
  projectId,
  originUserId,
  createTaskFromComment,
  agentId,
}: {
  task: TaskCreatedGlobally;
  userId: UserId;
  projectId: ProjectId;
  originUserId: number;
  createTaskFromComment?: { task: ITask; commentIndex: number };
  agentId?: AgentId | null;
}) {
  const autoAssignWork = import("@/utils/controllers/assignees/autoAssignForSection")
    .then(({ autoAssignForSection }) =>
      autoAssignForSection({
        taskId: task.id,
        projectId,
        sectionId: task.sectionId,
        currentUserId: userId,
        agentAssignerId: agentId,
      }),
    )
    .then((autoAssigned) => {
      if (autoAssigned === "ready") return "ready" as const;

      return import("@/lib/agentWebhooks/taskCreatedRecovery").then(
        async ({ recoverPendingAgentTaskCreatedWebhook }) => {
          const result = await recoverPendingAgentTaskCreatedWebhook(task.id, {
            userId,
            agentId: agentId ?? null,
          } as AgentWebhookActorInput);
          return result === "pending" ? "pending" as const : "ready" as const;
        },
      );
    })
    .catch((error) => {
      console.error("[task-create-global] agent task.created recovery failed", {
        taskId: task.id,
        error,
      });
      return import("@/lib/agentWebhooks/outbox").then(
        async ({ ensurePendingAgentTaskCreatedWebhook }) => {
          await ensurePendingAgentTaskCreatedWebhook(task.id);
          return "pending" as const;
        },
      );
    });
  const agentWebhookWork = autoAssignWork.then(async (autoAssigned) => {
    if (autoAssigned === "pending") {
      console.warn(
        "[task-create-global] task.created handoff remains pending for the recovery sweep",
        { taskId: task.id },
      );
      return;
    }
    const { emitAgentTaskCreatedWebhook, markAgentTaskCreatedReady } =
      await import("@/lib/agentWebhooks/outbox");
    await markAgentTaskCreatedReady(task.id);
    await emitAgentTaskCreatedWebhook({
      taskId: task.id,
      actor: { userId: originUserId as UserId, agentId: agentId as AgentId | null | undefined ?? null },
    });
  }).catch((error) => {
    console.error("[task-create-global] agent task.created webhook failed", {
      taskId: task.id,
      error,
    });
    return import("@/lib/agentWebhooks/outbox").then(
      async ({ ensurePendingAgentTaskCreatedWebhook }) => {
        await ensurePendingAgentTaskCreatedWebhook(task.id);
      },
    );
  });

  const work = Promise.allSettled([
    task.project.teamId
      ? prisma.team_Activity.update({
          where: { teamId: task.project.teamId },
          data: { total_tasks: { increment: 1 } },
          select: { id: true },
        })
      : Promise.resolve(),
    prisma.drafts.createMany({
      data: [
        {
          taskId: task.id,
          userId,
          type: "Comment",
          projectId,
          saved: false,
        },
        {
          taskId: task.id,
          userId,
          type: "Description",
          projectId,
          saved: false,
          content: "",
        },
      ],
    }),
    import("@/utils/controllers/turbopuffer/turbopufferHelper").then(
      ({ upsertTaskToTurbopuffer }) => upsertTaskToTurbopuffer(task.id),
    ),
    import("@/lib/queues/generateSummary").then(
      ({ default: scheduleTaskSummaryGeneration }) =>
        scheduleTaskSummaryGeneration({ taskId: task.id, agentId: agentId ?? null, ownerUserId: task.userId ?? userId }),
    ),
    import("@/lib/ai/labelClassifier").then(({ classifyNewTaskAiLabels }) =>
      classifyNewTaskAiLabels(task.id as TaskId, task.projectId as ProjectId),
    ),
    autoAssignWork.then(async () => {
      const { broadcastBoardChange } = await import("@/lib/realtime/server");
      await broadcastBoardChange(task.projectId as ProjectId, { originUserId } as { originUserId: UserId });
    }),
    createTaskFromComment
      ? createNewTaskFromComment(createTaskFromComment, task, userId, agentId)
      : Promise.resolve(),
    agentWebhookWork,
  ]).then((results) => {
    const failures = results.filter(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    if (failures.length > 0) {
      console.error(
        "[task-create] post-response work failed",
        failures.map(({ reason }) => reason),
      );
    }
  });

  waitUntil(work);
}

async function persistAssignee(
  tx: Prisma.TransactionClient,
  currentUser: IUser,
  taskId: TaskId,
  assignee: NormalizedTaskAssignee,
  agentAssignerId?: string | null
) {
  const assign = await tx.assignees.create({
    relationLoadStrategy: "join",
    data: {
      assignerId: currentUser.id,
      taskId,
      userId: assignee.userId,
      agentId: assignee.agentId,
      agentAssignerId,
    },
    include: {
      assigner: true,
      agent: {
        select: {
          id: true,
          userId: true,
          photoURL: true,
          displayName: true,
          revokedAt: true,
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
      user: {
        select: assignmentActivityUserSelect,
      },
    }
  });

  await tx.follower.deleteMany({
    where: { userId: assignee.userId, taskId },
  });

  return assign;
}

async function createAssigneeActivityAndNotification(
  currentUser: IUser,
  taskId: TaskId,
  projectId: ProjectId,
  assign: Awaited<ReturnType<typeof persistAssignee>>,
  agentAssignerId?: string | null,
) {
  let activityWrite: Promise<CommentId> | undefined;
  let notificationWrite: Promise<unknown> | undefined;
  const agentId = assign.agentId ?? undefined;

  if (assign.assigner && assign.assignerId) {
    const activityBody: ITaskAssignedActivity = {
      type: "TaskAssigned",
      data: {
        fromUser: {
          userId: currentUser.id,
          displayName: currentUser.displayName ?? "",
          user: currentUser,
        },
        updatedStatus: "Assigned",
        fromUserId: currentUser.id,
        toUser: {
          userId: assign.user.id,
          displayName: assign.user.displayName ?? "",
          user: assign.user,
        },
        fromAgent: assign.agentAssigner ?? undefined,
        toAgent: assign.agent ?? undefined,
      },
    };

    activityWrite = createCommentActivity(taskId, activityBody);
  }

  if (agentId && assign.agentId && assign.agent && !assign.agent.revokedAt) {
    notificationWrite = prisma.notification.create({
      data: {
        assignId: assign.id,
        agentId: assign.agentId,
        userId: assign.agent.userId,
        taskId,
        projectId,
        type: "Assigned",
        fromUserId: currentUser.id,
        ...(agentAssignerId ? { fromAgentId: agentAssignerId } : {}),
      },
      select: { id: true },
    });
  } else if (!agentId && assign.userId !== currentUser.id) {
    notificationWrite = import(
      "@/utils/controllers/notifications/creation-service/check-reminder_create-notification"
    ).then(({ default: checkReminderAndCreateNotification }) => checkReminderAndCreateNotification(
      assign.userId,
      projectId,
      taskId,
      {
        assignId: assign.id,
        userId: assign.userId,
        taskId,
        projectId,
        type: "Assigned",
        fromUserId: currentUser.id,
        ...(agentAssignerId ? { fromAgentId: agentAssignerId } : {}),
      }
    ));
  }

  const [commentId] = await Promise.all([activityWrite, notificationWrite]);
  return commentId;
}

async function createPriorityActivity(
  task: any,
  currentUser: IUser,
  priority: any
) {
  const activityBody: ITaskPriorityActivity = {
    type: "TaskPriority",
    data: {
      fromUserId: currentUser.id,
      fromUserDisplayName: currentUser.displayName ?? "",
      fromUser: currentUser,
      toPriority: {
        priority_index: priority.priority_index,
        Priority_Value: priority.Priority_Value,
        priority: priority as unknown as IPriority,
      },
      fromAgent: priority.addedByAgent ?? undefined,
    },
  };

  const commentId = await createCommentActivity(task.id, activityBody);
  return { priority, commentId };
}

async function createEstimateAndActivity(
  task: any,
  currentUser: IUser,
  estimate_: any,
  agentId?: AgentId | null
) {
  const estimate = await prisma.estimate.create({
    relationLoadStrategy: "join",
    data: {
      taskId: task.id,
      sectionId: task.sectionId ?? -1,
      projectId: task.projectId,
      addedByUserId: currentUser.id,
      estimate_index: estimate_.estimate_index,
      estimate_value: estimate_.estimate_value,
      addedByAgentId: agentId,
    },
    include: {
      addedByAgent: true,
    },
  });
  const activityBody: ITaskEstimateActivity = {
    type: "TaskEstimate",
    data: {
      fromUserId: currentUser.id,
      fromUserDisplayName: currentUser.displayName ?? "",
      fromUser: currentUser,
      fromAgent: estimate.addedByAgent ?? undefined,
      toEstimate: {
        estimate_index: estimate.estimate_index,
        estimate_value: estimate.estimate_value,
        estimate: estimate as unknown as IEstimate,
      },
    },
  };

  const commentId = await createCommentActivity(task.id, activityBody);
  return { estimate, commentId };
}

async function createCommentActivity(taskId: TaskId, activityBody: any) {
  const [comment, task] = await Promise.all([
    prisma.comment.create({
      data: {
        text: "",
        taskId: taskId,
        activity: activityBody,
      },
      select: { id: true },
    }),
    prisma.task.findUnique({
      where: { id: taskId },
      select: { updatedByUserIds: true },
    }),
  ]);

  const fromUserId =
    activityBody.data.fromUserId ?? activityBody.data.fromUser?.userId;
  if (fromUserId && !task?.updatedByUserIds?.includes(fromUserId)) {
    await prisma.task.update({
      where: { id: taskId },
      data: {
        updatedByUserIds: {
          push: fromUserId,
        },
      },
      select: { id: true },
    });
  }

  return comment.id as CommentId;
}

async function createNewTaskFromComment(
  createTaskFromComment: { task: ITask; commentIndex: number },
  newTask: any,
  creatorId: number,
  agentId?: AgentId | null,
) {
  try {
    const commentLink = `<a target="_blank" rel="noopener noreferrer nofollow" href="/detail/project-${createTaskFromComment.task?.projectId}/${createTaskFromComment.task?.uniqueIndex}#comment-${createTaskFromComment.commentIndex}">Comment-${createTaskFromComment.commentIndex}</a>`;
    const taskLink = `<a target="_blank" rel="noopener noreferrer nofollow" href="/detail/project-${newTask?.projectId}/${newTask?.uniqueIndex}">${newTask?.ticketNumber} | ${newTask.title}</a>`;
    const commentText = `Created ${taskLink} from ${commentLink}`;

    const [comment] = await Promise.all([
      prisma.comment.create({
        data: {
          text: `<p>${commentText}</p>`,
          creatorId,
          taskId: createTaskFromComment.task.id,
        },
        select: { id: true },
      }),
      prisma.taskRelations.create({
        data: {
          sourceTaskId: createTaskFromComment.task.id,
          targetTaskId: newTask.id,
          relationType: "RelatedTo",
        },
        select: { id: true },
      }),
    ]);

    await Promise.allSettled([
      import("@/utils/controllers/turbopuffer/turbopufferHelper").then(
        ({ upsertCommentToTurbopuffer }) =>
          upsertCommentToTurbopuffer(comment.id),
      ),
      import("@/lib/queues/generateSummary").then(
        ({ default: scheduleTaskSummaryGeneration }) =>
          scheduleTaskSummaryGeneration({
            taskId: createTaskFromComment.task.id,
            agentId: agentId ?? null,
            ownerUserId: creatorId,
          }),
      ),
    ]);
  } catch (error) {
    console.log("🤔 ~ createNewTaskFromComment ~ error:", error);
  }
}

export { schedulePostCreateWork, persistAssignee, createAssigneeActivityAndNotification, createPriorityActivity, createEstimateAndActivity, getActiveAgentOwnerId, isAgentAssignee };
export type { TaskCreatedGlobally, NormalizedTaskAssignee };
