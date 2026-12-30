import type { ProjectId, TaskId, UserId } from "@/lib/ids";
import { isPlanLimitReachedError } from "@/lib/planLimits";
import { notifyPlanLimitOwner } from "@/lib/planLimitNotifications";
import prisma from "@/lib/prisma";
import { createTaskCore } from "./createTaskCore";
import { isRecurrenceRule, nextOccurrence } from "@/lib/recurrence";
import { columnRoleFor } from "@/lib/mcp/boards/columnRole";
import { broadcastBoardChange } from "@/lib/realtime/server";
import { scheduleDueDateJob } from "@/utils/controllers/tasks/duedateQueue";

class RecurrenceAlreadyClaimedError extends Error {}

export async function spawnNextRecurrence(
  taskId: TaskId,
  anchorDate: Date | null | undefined,
  actingUserId: number,
  actingAgentId?: string | null,
): Promise<number | null> {
  const task = await prisma.task.findUnique({
    relationLoadStrategy: "join",
    where: { id: taskId },
    omit: { description: true, descriptionJson: true },
    include: {
      description_: { select: { content: true } },
      priority: { select: { priority_index: true } },
      estimate: { select: { estimate_index: true } },
      taskLabels: { select: { labelId: true } },
      assignees: { select: { userId: true, agentId: true } },
      project: { select: { uniqueIdentifier: true } },
    },
  });
  if (!task?.recurrence || !isRecurrenceRule(task.recurrence)) return null;
  const rule = task.recurrence;

  const labelIds = task.taskLabels.map((tl) => tl.labelId);
  const [sections, liveLabels] = await Promise.all([
    prisma.section.findMany({
      where: { projectId: task.projectId, deleted: false, visibility: true },
      orderBy: { ranking: "asc" },
      select: { id: true, section_title: true, isDone: true },
    }),
    labelIds.length > 0
      ? prisma.label.findMany({ where: { id: { in: labelIds }, projectId: task.projectId }, select: { id: true } })
      : Promise.resolve([]),
  ]);
  const target = sections.find((s) => columnRoleFor(s) !== "done");
  if (!target) return null;
  const liveLabelIds = liveLabels.map((label) => label.id);

  const nextDue = nextOccurrence(
    rule,
    task.dueDate ?? anchorDate ?? new Date(),
  );
  const anchorDue = task.dueDate ?? anchorDate ?? null;
  const nextStart = !task.startDate
    ? null
    : anchorDue
      ? new Date(
          nextDue.getTime() - (anchorDue.getTime() - task.startDate.getTime()),
        )
      : nextOccurrence(rule, task.startDate);

  let newTask;
  try {
    ({ task: newTask } = await createTaskCore({
      creationChannel: "api",
      title: task.title,
      description: task.description_?.content ?? "",
      userId: task.userId,
      actingUserId,
      actingAgentId,
      projectId: task.projectId,
      sectionId: target.id,
      sectionTitle: target.section_title,
      projectIdentifier: task.project?.uniqueIdentifier ?? "TASK",
      priorityIndex: task.priority?.priority_index ?? 0,
      estimateIndex: task.estimate?.estimate_index ?? 0,
      dueDate: nextDue,
      startDate: nextStart ?? undefined,
      recurrence: rule,
      labelIds: liveLabelIds,
      createDrafts: false,
      updateTeamActivity: false,
      claimInTx: async (tx) => {
        const claimed = await tx.task.updateMany({
          where: { id: taskId, recurrence: rule },
          data: { recurrence: null },
        });
        if (claimed.count !== 1) throw new RecurrenceAlreadyClaimedError();
      },
    }));
  } catch (error) {
    if (error instanceof RecurrenceAlreadyClaimedError) return null;
    if (!task.dueDate && anchorDate) {
      await prisma.task
        .updateMany({
          where: { id: taskId, recurrence: rule, dueDate: null },
          data: { dueDate: anchorDate },
        })
        .catch((restoreError: unknown) => {
          console.warn("[spawn-recurrence] Could not restore the due date after a failed spawn", restoreError instanceof Error ? restoreError.message : String(restoreError));
        });
    }
    if (isPlanLimitReachedError(error)) {
      await notifyPlanLimitOwner({
        projectId: task.projectId as ProjectId,
        taskId,
        title: task.title,
        actorUserId: actingUserId as UserId,
        error,
      });
      return null;
    }
    throw error;
  }

  await Promise.all([
    task.assignees.length > 0
      ? prisma.assignees.createMany({
          data: task.assignees.map((a) => ({ taskId: newTask.id, userId: a.userId, agentId: a.agentId })),
          skipDuplicates: true,
        })
      : Promise.resolve(),
    scheduleDueDateJob({ taskId: newTask.id, projectId: task.projectId }, nextDue),
  ]);
  void broadcastBoardChange(task.projectId as ProjectId);
  return newTask.id;
}

export async function sectionIsDone(sectionId: number | null): Promise<boolean> {
  if (!sectionId) return false;
  const section = await prisma.section.findUnique({
    where: { id: sectionId },
    select: { section_title: true, isDone: true },
  });
  return section ? columnRoleFor(section) === "done" : false;
}
