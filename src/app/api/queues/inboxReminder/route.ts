import { NextResponse } from "next/server";
import { z } from "zod";
import { appTaskWriteHandlers } from "@/lib/api/task-writes/appRoute";
import prisma from "@/lib/prisma";
import {
  cancelInboxReminderJob,
  cancelInboxReminderRevisionJob,
  cancelLegacyInboxReminderJobIfSafe,
  scheduleInboxReminderJob,
} from "@/utils/controllers/reminders/inboxReminderJobs";
import { logPersonal } from "@/utils/controllers/logs/quietPersonalLog";
import { reminderBoardFinder } from "@/utils/controllers/reminders/reminderBoard";
import { nextReminderRevision } from "@/utils/controllers/reminders/revision";
import { userCanAccessTask } from "@/utils/controllers/tasks/assertTaskAccess";
import { syncMyTasksSnoozeFromReminder } from "@/utils/controllers/tasks/myTasksSnooze";

export const runtime = "nodejs";

const REMINDER_LOCK_CLASS = 1_446_420_610;

const present = z.unknown().refine(Boolean);
const requiredFieldsSchema = z.object({
  taskId: present,
  remindAt: present,
  userId: z.unknown().optional(),
});
const reminderSchema = z.object({
  taskId: z.number().int(),
  projectId: z.number().int(),
  remindAt: z.coerce.date(),
  reminderOption: z.enum(["DurationComplete", "NewNotification"]).nullish(),
  remindTask: z.unknown().optional(),
});

function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

export const { GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS } = appTaskWriteHandlers({
  "*": async () => async (request, session) => {
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    const { userId } = session;
    const body = (await request.json()) ?? {};
    const [logResult, findBoardResult] = await Promise.allSettled([
      (async () => {
        await logPersonal(userId, "inboxReminder", { taskId: body.taskId ?? null, userId, outcome: "received" }, body);
      })(),
      reminderBoardFinder(session, body.projectId),
    ]);
    settledValue(logResult);
    const findBoard = settledValue(findBoardResult);

    const required = requiredFieldsSchema.safeParse(body);
    if (!required.success || !findBoard) return NextResponse.json({ message: "Missing Required Information" }, { status: 400 });
    if (required.data.userId != null && Number(required.data.userId) !== userId) {
      return NextResponse.json({ message: "Forbidden" }, { status: 403 });
    }
    const taskIdNum = Number(required.data.taskId);
    const [accessResult, boardResult] = await Promise.allSettled([
      userCanAccessTask(userId, taskIdNum),
      findBoard(taskIdNum),
    ]);
    if (!settledValue(accessResult)) {
      return NextResponse.json({ message: "Forbidden" }, { status: 403 });
    }
    const boardId = settledValue(boardResult);
    if (!boardId) return NextResponse.json({ message: "Forbidden" }, { status: 403 });

    try {
      const { taskId, projectId, remindAt: remindAtDate, reminderOption, remindTask } = reminderSchema.parse({ ...body, projectId: boardId });
      const defaultInvoke = reminderOption ?? "DurationComplete";
      const reminder = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${REMINDER_LOCK_CLASS}::int, ${taskId}::int)`
        const existing = await tx.reminder.findMany({
          where: { userId, taskId },
          orderBy: { id: "asc" },
          select: {
            id: true,
            userId: true,
            taskId: true,
            status: true,
            remindAt: true,
            createdAt: true,
            updatedAt: true,
          },
        })
        const writeRevision = nextReminderRevision(existing)
        const active = existing.filter((item) => item.status === "Normal")
        if (active.length > 1) {
          await tx.reminder.updateMany({
            where: { id: { in: active.slice(1).map((item) => item.id) } },
            data: { status: "Archive", updatedAt: writeRevision },
          })
        }
        const previous = active[0] ?? null
        const saved = previous
          ? await tx.reminder.update({
              where: { id: previous.id },
              data: {
                projectId,
                remindAt: remindAtDate,
                updatedAt: writeRevision,
                invokeCondition: defaultInvoke,
              },
            })
          : await tx.reminder.create({
              data: {
                userId,
                taskId,
                remindAt: remindAtDate,
                projectId,
                updatedAt: writeRevision,
                invokeCondition: defaultInvoke,
              },
            })
        await tx.notification.updateMany({
          where: { userId, taskId, status: "Normal", agentId: null },
          data: { status: "Archive", archivedAt: new Date() },
        })
        if (remindTask === false) {
          await tx.notification.create({
            data: {
              userId,
              taskId,
              projectId,
              type: "TaskReminder",
              status: "Archive",
              fromUserId: userId,
            },
            select: { id: true },
          })
        }
        await syncMyTasksSnoozeFromReminder({
          userId,
          taskId,
          snoozeUntil: remindAtDate,
          client: tx,
        })
        return { reminder: saved, previous }
      })
      await Promise.all([
        cancelInboxReminderJob(userId, taskId),
        cancelInboxReminderRevisionJob(reminder.previous),
        cancelLegacyInboxReminderJobIfSafe(userId, taskId),
      ])
      await scheduleInboxReminderJob(reminder.reminder, remindAtDate)
      return NextResponse.json(reminder.reminder);
    } catch (error) {
      return NextResponse.json(error, { status: 500 });
    }
  },
}, { authorizationEndpoint: "shared-session" });
