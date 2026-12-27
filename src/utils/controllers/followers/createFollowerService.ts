import { IFCMReqBody } from "@/models/model";
import { sendDataNewCommentFCM } from "@/utils/controllers/FCM";
import prisma from "@/lib/prisma";
import { YPER4_651_SELF_FOLLOW_QUIET_FLAG } from "@/lib/flags/definitions/yper4-651-self-follow-quiet";
import checkReminderAndCreateNotification from "@/utils/controllers/notifications/creation-service/check-reminder_create-notification";
import { createAgentMentionNotification } from "@/utils/controllers/notifications/createAgentMentionNotification";
import { checkIfBoardMember } from "@/utils/controllers/tasks/getSharedTask";

export async function createFollowerService(params: {
  userId?: number;
  agentId?: string | null;
  taskId: number;
  mentionById: number;
  commentId?: number;
  fromAgentId?: string | null;
}): Promise<{ status: number; body: any }> {
  try {
    const { taskId, mentionById, agentId, commentId, fromAgentId } = params;
    let { userId } = params;
    if (!taskId) {
      return { status: 400, body: { message: "Missing required information." } };
    }

    const task = await prisma.task.findUnique({
      where: { id: taskId },
      select: { userId: true, projectId: true, agentId: true },
    });

    if (!task) {
      return { status: 404, body: { message: "Task not found." } };
    }

    const agent = agentId
      ? await prisma.agent.findFirst({
          select: { id: true, userId: true },
          where: {
            id: agentId,
            revokedAt: null,
            OR: [
              { userId: mentionById },
              {
                visibility: "TEAM",
                members: { some: { projectId: task.projectId } },
              },
            ],
          },
        })
      : undefined;

    if (agentId && !agent) {
      return { status: 404, body: { message: "Agent not found." } };
    }
    if (!userId && agent) userId = agent.userId;

    if (!userId) {
      return { status: 400, body: { message: "Missing required information." } };
    }

    const notifyAgentMention = async () => {
      if (!agentId || !agent) return;
      await createAgentMentionNotification({
        agentId,
        taskId,
        projectId: task.projectId,
        mentionedBy: mentionById,
        commentId,
        fromAgentId,
      });
    };

    if (!agentId && task.userId === userId) {
      return { status: 201, body: "Task owner cannot be added as follower." };
    }

    if (agentId && task.agentId === agentId) {
      await notifyAgentMention();
      return { status: 201, body: "Task owner cannot be added as follower." };
    }

    const joinedThroughAgentBoardMembership =
      params.userId === undefined && agent != null && agent.userId !== mentionById;

    const [assignee, boardAccess, existingFollower] = await Promise.all([
      prisma.assignees.findFirst({ select: { id: true }, where: { userId, taskId, agentId } }),
      joinedThroughAgentBoardMembership ? 200 : checkIfBoardMember(userId, task.projectId),
      prisma.follower.findFirst({ select: { id: true }, where: { userId, taskId, agentId } }),
    ]);

    if (assignee) {
      await notifyAgentMention();
      return { status: 201, body: "User/Agent exists as an assignee." };
    }

    if (boardAccess === 201) {
      return {
        status: 403,
        body: { message: "User does not belong in this board." },
      };
    }
    if (boardAccess !== 200) {
      return { status: 404, body: { message: "Board not found." } };
    }

    if (existingFollower) {
      await notifyAgentMention();
      return { status: 201, body: "User/Agent is already a follower." };
    }

    const newFollower = await prisma.follower.create({
      relationLoadStrategy: "join",
      data: {
        userId,
        taskId,
        mentionById,
        agentId,
      },
      include: {
        task: true,
      },
    });

    const notificationTargetUserId = agent ? agent.userId : userId;
    const devicesPromise = !agentId
      ? prisma.subscribedDevices.findMany({ where: { userId: userId } })
      : Promise.resolve([]);
    const mentionedByPromise = !agentId
      ? prisma.user.findFirst({ select: { displayName: true }, where: { id: mentionById } })
      : Promise.resolve(null);
    const suppressSelfFollowPromise =
      notificationTargetUserId === mentionById && !fromAgentId
        ? import("@/lib/flags").then(({ isFeatureEnabled }) =>
            isFeatureEnabled(YPER4_651_SELF_FOLLOW_QUIET_FLAG, mentionById),
          )
        : Promise.resolve(false);
    const [devices, mentionedBy, suppressSelfFollowNotification] =
      await Promise.all([devicesPromise, mentionedByPromise, suppressSelfFollowPromise]);

    const [notification] = await Promise.all([
      suppressSelfFollowNotification
        ? Promise.resolve(undefined)
        : checkReminderAndCreateNotification(
            notificationTargetUserId,
            newFollower.task.projectId,
            taskId,
            {
              userId: notificationTargetUserId,
              fromUserId: mentionById,
              type: "AddedToFollowerInTask",
              taskId,
              projectId: newFollower.task.projectId,
              ...(agentId ? { agentId: agentId } : {}),
            },
          ),
      notifyAgentMention(),
    ]);

    if (notification && !agentId) {
      const body: IFCMReqBody = {
        type: "addFollower",
        notificationTitle: `${mentionedBy?.displayName?.trim() || "Someone"} added you to a task`,
        notificationBody: newFollower.task.title,
        devices: devices,
        payload: newFollower,
        taskId,
        taskTitle: newFollower.task.title,
        afterAppDomain: `detail/project-${newFollower.task.projectId}/${newFollower.task.uniqueIndex}`,
      };

      await sendDataNewCommentFCM(body);
    }

    return { status: 200, body: newFollower };
  } catch (error) {
    console.log(
      "🚀 ~ handler ~ error in /api/follower/createFollower:",
      error,
    );
    return { status: 400, body: { message: JSON.stringify(error) } };
  }
}
