import type { TaskId } from "@/lib/ids";
import prisma from "@/lib/prisma";
import type { Prisma } from "@prisma/client";
import { parseMyTasksSnoozeUntil } from "@/lib/myTasksSnooze";
import { userCanAccessTask } from "@/utils/controllers/tasks/assertTaskAccess";
import { withTaskInboxWriteLock } from "@/lib/taskCardActions/writeLocks";
import { nextReminderRevision } from "@/utils/controllers/reminders/revision";
import {
  cancelInboxReminderJob,
  cancelInboxReminderRevisionJob,
  cancelLegacyInboxReminderJobIfSafe,
  scheduleInboxReminderJob,
} from "@/utils/controllers/reminders/inboxReminderJobs";
import type { IReminder } from "@/models/model";

export type SetMyTasksSnoozeResult =
  | {
      ok: true;
      assignmentId: number;
      taskId: number;
      snoozeUntil: string | null;
    }
  | { ok: false; status: number; error: string };

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function readTaskAndAccess(userId: number, taskId: number) {
  return Promise.allSettled([
    (async () =>
      prisma.task.findFirst({
        where: { id: taskId, deletedAt: null, status: "Normal" },
        select: { id: true, projectId: true },
      }))(),
    (async () => userCanAccessTask(userId, taskId))(),
  ]);
}

export async function setMyTasksSnooze(args: {
  userId: number;
  assignmentId?: number;
  taskId?: number;
  snoozeUntil: unknown;
  now?: Date;
}): Promise<SetMyTasksSnoozeResult> {
  const now = args.now ?? new Date();
  const parsed = parseMyTasksSnoozeUntil(args.snoozeUntil, now);
  if (!parsed.ok) {
    return { ok: false, status: 400, error: parsed.error };
  }

  const byAssignment = isPositiveInt(args.assignmentId);
  const byTask = isPositiveInt(args.taskId);
  if (!byAssignment && !byTask) {
    return {
      ok: false,
      status: 400,
      error: "assignmentId or taskId is required",
    };
  }

  try {
    const earlyTaskReads = byAssignment
      ? null
      : readTaskAndAccess(args.userId, args.taskId!);
    const [assignmentResult] = await Promise.allSettled([
      (async () =>
        prisma.assignees.findFirst({
          where: {
            ...(byAssignment ? { id: args.assignmentId } : { taskId: args.taskId }),
            userId: args.userId,
            agentId: null,
          },
          select: { id: true, taskId: true },
        }))(),
      earlyTaskReads,
    ]);
    if (assignmentResult.status === "rejected") throw assignmentResult.reason;
    const assignment = assignmentResult.value;
    if (!assignment) {
      return { ok: false, status: 404, error: "Assignment not found" };
    }

    const [taskResult, accessResult] = await (earlyTaskReads ??
      readTaskAndAccess(args.userId, assignment.taskId));
    if (taskResult.status === "rejected") throw taskResult.reason;
    const task = taskResult.value;
    if (!task) {
      return { ok: false, status: 404, error: "Task not found" };
    }

    if (accessResult.status === "rejected") throw accessResult.reason;
    if (!accessResult.value) {
      return { ok: false, status: 403, error: "Forbidden" };
    }

    const snoozeUntil = parsed.snoozeUntil;
    const saved = await withTaskInboxWriteLock(assignment.taskId as TaskId, async (tx) => {
      const [updatedResult, existingResult] = await Promise.allSettled([
        (async () =>
          tx.assignees.updateMany({
            where: {
              id: assignment.id,
              userId: args.userId,
              agentId: null,
            },
            data: { snoozeUntil },
          }))(),
        (async () =>
          tx.reminder.findMany({
            where: { userId: args.userId, taskId: assignment.taskId },
            orderBy: { id: "asc" },
          }))(),
      ]);
      if (updatedResult.status === "rejected") throw updatedResult.reason;
      if (updatedResult.value.count !== 1) {
        return { conflict: true as const };
      }
      if (existingResult.status === "rejected") throw existingResult.reason;
      const existing = existingResult.value;
      const active = existing.filter((item) => item.status === "Normal");

      if (snoozeUntil === null) {
        if (active.length === 0) {
          return {
            conflict: false as const,
            archived: [],
            previous: null,
            reminder: null,
          };
        }
        const writeRevision = nextReminderRevision(existing);
        await tx.reminder.updateMany({
          where: {
            userId: args.userId,
            taskId: assignment.taskId,
            status: "Normal",
          },
          data: { status: "Archive", updatedAt: writeRevision },
        });
        return {
          conflict: false as const,
          archived: active,
          previous: null,
          reminder: null,
        };
      }

      const writeRevision = nextReminderRevision(existing);
      if (active.length > 1) {
        await tx.reminder.updateMany({
          where: { id: { in: active.slice(1).map((item) => item.id) } },
          data: { status: "Archive", updatedAt: writeRevision },
        });
      }
      const previous = active[0] ?? null;
      const reminder = previous
        ? await tx.reminder.update({
            where: { id: previous.id },
            data: {
              projectId: task.projectId,
              remindAt: snoozeUntil,
              updatedAt: writeRevision,
              invokeCondition: "DurationComplete",
            },
          })
        : await tx.reminder.create({
            data: {
              userId: args.userId,
              taskId: assignment.taskId,
              projectId: task.projectId,
              remindAt: snoozeUntil,
              updatedAt: writeRevision,
              invokeCondition: "DurationComplete",
            },
          });
      return {
        conflict: false as const,
        archived: active.slice(1),
        previous,
        reminder,
      };
    });

    if (saved.conflict) {
      return { ok: false, status: 409, error: "Assignment changed; retry" };
    }

    await cancelInboxReminderJob(args.userId, assignment.taskId);
    for (const reminder of saved.archived) {
      await cancelInboxReminderRevisionJob(reminder as unknown as IReminder);
    }
    await cancelInboxReminderRevisionJob(saved.previous as unknown as IReminder | null);
    await cancelLegacyInboxReminderJobIfSafe(args.userId, assignment.taskId);
    if (saved.reminder && snoozeUntil) {
      await scheduleInboxReminderJob(
        saved.reminder as unknown as IReminder,
        snoozeUntil,
      );
    }

    return {
      ok: true,
      assignmentId: assignment.id,
      taskId: assignment.taskId,
      snoozeUntil: snoozeUntil ? snoozeUntil.toISOString() : null,
    };
  } catch (error) {
    console.error("[myTasksSnooze] set failed", error);
    return { ok: false, status: 500, error: "Unable to snooze task" };
  }
}

type SyncMyTasksSnoozeArgs = {
  userId: number;
  snoozeUntil: Date | string | null;
  client?: Prisma.TransactionClient | typeof prisma;
  snoozeUntilAtOrBefore?: Date | string | null;
} & (
  | { taskId: number; taskIds?: undefined }
  | { taskIds: readonly number[]; taskId?: undefined }
);

export async function syncMyTasksSnoozeFromReminder(
  args: SyncMyTasksSnoozeArgs,
): Promise<void> {
  const uniqueTaskIds =
    args.taskIds === undefined ? [args.taskId] : [...new Set(args.taskIds)];
  if (uniqueTaskIds.length === 0) return;
  const client = args.client ?? prisma;
  const parsed = parseMyTasksSnoozeUntil(args.snoozeUntil);
  if (!parsed.ok) return;
  const cutoff = args.snoozeUntilAtOrBefore == null
    ? null
    : new Date(args.snoozeUntilAtOrBefore);
  const validCutoff = cutoff && Number.isFinite(cutoff.getTime()) ? cutoff : null;
  await client.assignees.updateMany({
    where: {
      userId: args.userId,
      taskId: uniqueTaskIds.length === 1 ? uniqueTaskIds[0] : { in: uniqueTaskIds },
      agentId: null,
      ...(parsed.snoozeUntil === null && validCutoff
        ? { snoozeUntil: { lte: validCutoff } }
        : {}),
    },
    data: { snoozeUntil: parsed.snoozeUntil },
  });
}
