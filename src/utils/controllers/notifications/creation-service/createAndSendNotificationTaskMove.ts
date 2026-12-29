import { NotificationType, Prisma } from "@prisma/client";
import idsToSendNotificationsTo from "../IdsToSendNotificationsTo";
import prisma from "@/lib/prisma";
import { IFCMReqBody } from "@/models/model";
import { sendDataNewCommentFCM } from "../../FCM";
import checkReminderAndCreateNotification from "./check-reminder_create-notification";
import { format, isValid } from "date-fns";
interface ICreateNotification {
  taskId: number;
  projectId: number;
  fromUserId: number;
  userId: number;
  type: NotificationType;
  fromAgentId?: string | null;
}

const RECIPIENT_WRITE_CONCURRENCY = 5;

const DELIVERED_TYPES: ReadonlySet<NotificationType> = new Set<NotificationType>([
  "TaskArchived",
  "TaskDueDate",
  "TaskUpdateDescription",
]);

function isQuietNotification(
  type: NotificationType,
  fromAgentId: string | null | undefined,
) {
  if (!DELIVERED_TYPES.has(type)) return true;
  return Boolean(fromAgentId) && type === "TaskUpdateDescription";
}

const sendNotificationForTask = async (
  senderId: number,
  type: NotificationType,
  taskId: number,
  projectId: number,
  fromAgentId?: string | null,
) => {
  if (isQuietNotification(type, fromAgentId)) return true;

  const task = await prisma.task.findUnique({ where: { id: taskId } });
  if (!task) return false;

  const userIds = await idsToSendNotificationsTo(
    taskId,
    senderId,
    task.userId,
    projectId,
    fromAgentId
  );

  return notifyUsers(userIds, task, senderId, projectId, fromAgentId, type);
};

async function notifyUsers(
  userIds: number[],
  task: any,
  senderId: number,
  projectId: number,
  fromAgentId: string | null | undefined,
  type: NotificationType,
) {
  if (userIds.length === 0) return true;

  const [devicesByUserId, spamming, bouncing] = await Promise.all([
    loadDevicesByUserId(userIds),
    avoidSpamNotification(userIds, task.id),
    isBounceBackNotification(task, type),
  ]);

  const notifyUser = async (userId: number) => {
    const notificationCreated = await createNotification({
      taskId: task.id,
      projectId,
      fromUserId: senderId,
      userId,
      type,
      fromAgentId,
    });
    if (!notificationCreated) return;

    const devices = devicesByUserId.get(userId) ?? [];

    let body: IFCMReqBody;

    switch (type) {
      case "TaskArchived": {
        const archivebody = task?.status === "Archive" ? "archived" : "unarchived";
        body = {
          type,
          notificationTitle: `${notificationCreated.fromUser?.displayName} ${archivebody} "${task?.title}"`,
          notificationBody: `"${task?.title}" has been ${archivebody}.`,
          devices,
          payload: notificationCreated,
          taskId: task.id,
          taskTitle: task?.title ?? "",
          afterAppDomain: `detail/project-${task?.projectId}/${task?.uniqueIndex}`,
        };
        break;
      }
      case "TaskDueDate": {
        const dueDate = task?.dueDate ? new Date(task.dueDate) : undefined;
        const hasDueDate = Boolean(dueDate && isValid(dueDate));
        const notificationBody = hasDueDate
          ? `Due ${format(dueDate as Date, "d MMM yyyy")}`
          : `Removed the due date.`;
        const dueDateActor =
          notificationCreated?.fromUser?.displayName?.trim() || "Someone";
        body = {
          type,
          notificationTitle: hasDueDate
            ? `${dueDateActor} set a due date on "${task?.title}"`
            : `${dueDateActor} removed the due date on "${task?.title}"`,
          notificationBody,
          devices,
          payload: notificationCreated,
          taskId: task.id,
          taskTitle: task?.title ?? "",
          afterAppDomain: `detail/project-${task?.projectId}/${task?.uniqueIndex}`,
        };
        break;
      }
      case "TaskUpdateDescription": {
        body = {
          type,
          notificationTitle: `${notificationCreated.fromUser?.displayName} updated "${task?.title}"`,
          notificationBody: `"${task?.title}" description has been updated`,
          devices,
          payload: notificationCreated,
          taskId: task.id,
          taskTitle: task?.title ?? "",
          afterAppDomain: `detail/project-${task?.projectId}/${task?.uniqueIndex}`,
        };
        break;
      }
      default:
        return;
    }

    await emailAndDeviceNotification(
      spamming || bouncing,
      body,
    );
  };

  for (let start = 0; start < userIds.length; start += RECIPIENT_WRITE_CONCURRENCY) {
    await Promise.all(
      userIds.slice(start, start + RECIPIENT_WRITE_CONCURRENCY).map(notifyUser),
    );
  }
  return true;
}

async function loadDevicesByUserId(userIds: number[]) {
  const devicesByUserId = new Map<number, IFCMReqBody["devices"]>();
  const allDevices = await prisma.subscribedDevices.findMany({
    relationLoadStrategy: "join",
    where: { userId: { in: userIds } },
    include: { user: true },
  });
  for (const device of allDevices) {
    const devices = devicesByUserId.get(device.userId);
    if (devices) devices.push(device);
    else devicesByUserId.set(device.userId, [device]);
  }
  return devicesByUserId;
}

async function emailAndDeviceNotification(
  spamming: boolean,
  fcmBody: IFCMReqBody,
) {
  if (spamming) return;
  sendDataNewCommentFCM(fcmBody);
}

async function createNotification(data: ICreateNotification) {
  return await checkReminderAndCreateNotification(
    data.userId,
    data.projectId,
    data.taskId,
    {
      ...data,
      ...(data.fromAgentId ? { fromAgentId: data.fromAgentId } : {}),
    },
  );
}

async function avoidSpamNotification(userIds: number[], taskId: number) {
  const currentDate = new Date();
  const spamTime = new Date(currentDate.getTime() - 8000);
  const notifications = await prisma.notification.findMany({
    where: {
      createdAt: {
        gte: spamTime,
        lt: currentDate,
      },
      taskId,
      userId: { in: userIds },
      type: "TaskMoved",
    },
  });

  if (notifications.length > 0) {
    await prisma.notification.deleteMany({
      where: { id: { in: notifications.map((x) => x.id) } },
    });
    return true;
  }
  return false;
}

const BOUNCE_BACK_WINDOW_MS = 15 * 60 * 1000;

async function isBounceBackNotification(
  task: { id: number; sectionId: number | null; status: string | null },
  type: NotificationType,
) {
  if (type !== "TaskMoved" && type !== "TaskArchived") return false;
  const now = Date.now();
  const activities = await prisma.comment.findMany({
    where: {
      taskId: task.id,
      createdAt: {
        gte: new Date(now - BOUNCE_BACK_WINDOW_MS),
        lt: new Date(now - 8000),
      },
      activity: { not: Prisma.DbNull },
    },
    select: { activity: true },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  return activities.some(({ activity }) => {
    const a = activity as {
      type?: unknown;
      data?: {
        toSection?: { sectionId?: unknown } | null;
        newStatus?: unknown;
      } | null;
    } | null;
    if (type === "TaskMoved") {
      return a?.type === "TaskMove" && a?.data?.toSection?.sectionId === task.sectionId;
    }
    return a?.type === "TaskArchive" && a?.data?.newStatus === task.status;
  });
}

export default sendNotificationForTask;
