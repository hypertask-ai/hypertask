import { cancelJobById, scheduleJobById } from "@/lib/qstash";
import type { IReminder } from "@/models/model";
import prisma from "@/lib/prisma";

export const INBOX_QUEUE_PATH = "/api/queues/inboxQueue";

type InboxReminderJob = Pick<IReminder, "id" | "userId" | "taskId" | "updatedAt" | "remindAt">;

function reminderRevision(reminder: InboxReminderJob) {
  const value = reminder.updatedAt ?? reminder.remindAt;
  const timestamp = new Date(value as Date | string).getTime();
  return Number.isFinite(timestamp) ? timestamp : reminder.id;
}

export function buildInboxReminderJobId(reminder: InboxReminderJob) {
  return `notifications-for-user-${reminder.userId}-task-${reminder.taskId}-revision-${reminderRevision(reminder)}`;
}

export async function scheduleInboxReminderJob(reminder: InboxReminderJob, runAt: Date) {
  return scheduleJobById({
    jobId: buildInboxReminderJobId(reminder),
    path: INBOX_QUEUE_PATH,
    body: reminder,
    notBefore: Math.floor(runAt.getTime() / 1000),
  });
}

export async function cancelInboxReminderJob(userId: number, taskId: number) {
  return cancelJobById(`notifications-for-user-${userId}-task-${taskId}`, INBOX_QUEUE_PATH);
}

export async function cancelInboxReminderRevisionJob(reminder: InboxReminderJob | null | undefined) {
  if (!reminder) return false;
  await cancelJobById(buildInboxReminderJobId(reminder), INBOX_QUEUE_PATH);
  return true;
}

export async function cancelLegacyInboxReminderJobIfSafe(userId: number, taskId: number) {
  const otherActiveReminder = await prisma.reminder.findFirst({
    where: { taskId, status: "Normal", userId: { not: userId } },
    select: { id: true },
  });
  if (otherActiveReminder) return false;
  await cancelJobById(`notifications-for-task-${taskId}`, INBOX_QUEUE_PATH);
  return true;
}
