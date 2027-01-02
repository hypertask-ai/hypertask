import { isPlanLimitReachedError } from "@/lib/planLimits";
import type { AgentTokenTeamScope } from '@/lib/mcp/auth/types';
import prisma from "@/lib/prisma";
import { Prisma, type Status, type Task } from "@prisma/client";
import generateRank from "@/utils/generateRank";
import { getNextUniqueTaskIndex } from "./getNextUniqueTaskIndex";
import type { TicketNumber } from "@/lib/tasks/ticketNumber";
import {
  cancelDueDateJob,
  scheduleDueDateJob,
} from "@/utils/controllers/tasks/duedateQueue";
import { subMinutes } from "date-fns";
import {
  TASK_IDENTITY_CONFLICT_CODE,
  updateTaskSingle,
} from "@/utils/controllers/tasks/single";
import { IUser } from "@/models/model";
import { toErrorMessage } from "@/lib/api/errorMessage";
import { autoAssignForSection } from "@/utils/controllers/assignees/autoAssignForSection";
import { taskWriteAccessWhere } from "@/utils/controllers/projects/getAllIncludes";
import { archivedBoardTicketRefusal } from "@/utils/controllers/projects/archivedBoardTickets";

import { upsertPageToTurbopuffer } from "../turbopuffer/turbopufferHelper";

const TASK_IDENTITY_ALLOCATION_ATTEMPTS = 3;

export async function getTaskWithNestedSubtasks(taskId: number, visited = new Set<number>()): Promise<any> {
  if (visited.has(taskId)) return null;
  visited.add(taskId);
  const task = await prisma.task.findUnique({
    where: { id: taskId },
    omit: { description: true, descriptionJson: true },
    include: {
      subTasks: {
        omit: { description: true, descriptionJson: true },
        include: { subTasks: { omit: { description: true, descriptionJson: true } } },
      },
    },
    relationLoadStrategy: "join",
  });
  if (!task) return null;
  if (task.subTasks?.length > 0) {
    const subTasks = await Promise.all(
      task.subTasks.map((st) => {
        if (visited.has(st.id)) return null;
        if (Array.isArray(st.subTasks) && st.subTasks.length === 0) {
          visited.add(st.id);
          return st.status === "Deleted" ? null : st;
        }
        return getTaskWithNestedSubtasks(st.id, visited);
      })
    );
    task.subTasks = subTasks.filter((subTask) => subTask !== null);
  }
  return task;
}

async function getProjectData(projectId: number, currentProjectId: number, sectionId: number) {
  const [newProject, currentProject, section] = await Promise.all([
    prisma.project.findUnique({
      where: { id: projectId },
      select: { name: true, title: true, status: true, uniqueIdentifier: true, teamId: true },
    }),
    prisma.project.findUnique({ where: { id: currentProjectId }, select: { teamId: true } }),
    prisma.section.findUnique({
      where: { id: sectionId },
      select: { projectId: true, section_title: true },
    }),
  ]);
  return { newProject, currentProject, section };
}

async function getNewTaskRanking(sectionId: number, projectId: number) {
  const lastTask = await prisma.task.findFirst({
    where: { sectionId, projectId },
    orderBy: { ranking: "asc" },
    select: { ranking: true },
  });
  return generateRank(undefined, lastTask?.ranking);
}

type DestinationIdentityWrite = {
  id: number;
  projectId: number;
  uniqueIndex: TicketNumber;
  ticketNumber: string;
  updatedAt: Date;
  [field: string]: unknown;
};

async function moveTaskWithDestinationIdentity({
  taskId,
  projectId,
  sectionId,
  sectionTitle,
  projectIdentifier,
  parentTaskId,
  currentUser,
  agentId,
  teamScope,
  expectedStatus,
}: {
  taskId: number;
  projectId: number;
  sectionId: number;
  sectionTitle: string;
  projectIdentifier: string;
  parentTaskId: number | null;
  currentUser: IUser;
  agentId?: string | null;
  teamScope?: AgentTokenTeamScope | null;
  expectedStatus?: Status;
}) {
  for (let attempt = 0; ; attempt++) {
    const [nextUniqueIndex, ranking] = await Promise.all([
      getNextUniqueTaskIndex(projectId),
      getNewTaskRanking(sectionId, projectId),
    ]);
    let movedPageIds: number[] = [];
    const destinationIdentity: DestinationIdentityWrite = {
      id: taskId,
      projectId,
      cycleId: null,
      sectionId,
      ranking,
      section: sectionTitle,
      uniqueIndex: nextUniqueIndex,
      ticketNumber: `${projectIdentifier}-${nextUniqueIndex}`,
      updatedAt: new Date(),
      parentTaskId,
    };
    const result = await updateTaskSingle(
      destinationIdentity,
      currentUser,
      agentId,
      {
        allowProjectChange: true,
        teamScope,
        expectedStatus,
        onProjectChangedInTx: async (tx, before, after) => {
          movedPageIds = await syncTaskPagesInTx(tx, before, after);
        },
        skipAutoAssign: true,
        skipRecurrence: true,
      },
    );
    if (result.status === 200) {
      await Promise.all(movedPageIds.map((id) => upsertPageToTurbopuffer(id).catch((error) => {
        console.error("Page indexing failed after task move", error);
      })));
    }
    if (
      result.status === 200 ||
      result.json?.code !== TASK_IDENTITY_CONFLICT_CODE ||
      attempt === TASK_IDENTITY_ALLOCATION_ATTEMPTS - 1
    ) {
      return result;
    }
  }
}

async function syncTaskPagesInTx(
  tx: Prisma.TransactionClient,
  before: Task,
  after: Task,
) {
  const affected = await tx.page.findMany({
    where: { links: { some: { taskId: after.id, removedAt: null } } },
    select: { id: true, parentPageId: true },
  });
  if (affected.length === 0) return [];

  const pageIds = affected.map((page) => page.id);
  const lockIds = [...new Set([
    ...pageIds,
    ...affected.flatMap((page) => page.parentPageId == null ? [] : [page.parentPageId]),
  ])];
  await tx.$queryRaw`
    SELECT id FROM "Page"
    WHERE id IN (${Prisma.join(lockIds)})
      OR "parentPageId" IN (${Prisma.join(pageIds)})
    ORDER BY id
    FOR UPDATE
  `;
  const pages = await tx.page.findMany({
    where: { id: { in: pageIds } },
    select: { id: true, projectId: true, links: { select: { removedAt: true, taskId: true } } },
    relationLoadStrategy: "join",
  });
  const movingIds = pages
    .filter((page) => {
      const activeLinks = page.links.filter((link) => link.removedAt === null);
      return page.projectId === before.projectId &&
        activeLinks.length === 1 && activeLinks[0].taskId === after.id;
    })
    .map((page) => page.id);
  if (movingIds.length === 0) return [];

  await tx.page.updateMany({
    where: { id: { in: movingIds } },
    data: { projectId: after.projectId },
  });
  return movingIds;
}

async function detachSplitPageHierarchy(taskIds: number[]) {
  await prisma.$transaction(async (tx) => {
    const affected = await tx.page.findMany({
      where: { links: { some: { taskId: { in: taskIds }, removedAt: null } } },
      select: { id: true, parentPageId: true },
    });
    if (affected.length === 0) return;
    const pageIds = affected.map((page) => page.id);
    const lockIds = [...new Set([
      ...pageIds,
      ...affected.flatMap((page) => page.parentPageId == null ? [] : [page.parentPageId]),
    ])];
    await tx.$queryRaw`
      SELECT id FROM "Page"
      WHERE id IN (${Prisma.join(lockIds)})
        OR "parentPageId" IN (${Prisma.join(pageIds)})
      ORDER BY id
      FOR UPDATE
    `;
    const pages = await tx.page.findMany({
      where: { OR: [{ id: { in: pageIds } }, { parentPageId: { in: pageIds } }] },
      select: { id: true, projectId: true, parentPage: { select: { projectId: true } } },
      relationLoadStrategy: "join",
    });
    const splitIds = pages.filter((page) => page.parentPage && page.parentPage.projectId !== page.projectId)
      .map((page) => page.id);
    if (splitIds.length > 0) {
      await tx.page.updateMany({
        where: { id: { in: splitIds } },
        data: { parentPageId: null },
      });
    }
  });
}

async function moveAllSubtasksRecursively(
  subtasks: any[],
  projectId: number,
  sectionId: number,
  projectIdentifier: string,
  parentTaskId: number,
  currentUser: IUser,
  agentId?: string | null,
  teamScope?: AgentTokenTeamScope | null,
  movedTaskIds: number[] = [],
  sectionTitle?: string,
): Promise<MoveTaskToDifferentBoardResult> {
  const resolvedSectionTitle = sectionTitle === undefined
    ? (await prisma.section.findUnique({ where: { id: sectionId }, select: { section_title: true } }))?.section_title ?? ""
    : sectionTitle;
  for (const subtask of subtasks) {
    const result = await moveTaskWithDestinationIdentity({
      taskId: subtask.id,
      projectId,
      sectionId,
      sectionTitle: resolvedSectionTitle,
      projectIdentifier,
      parentTaskId,
      currentUser,
      agentId,
      teamScope,
    });
    if (result.status !== 200) {
      if (isPlanLimitReachedError(result.json)) throw result.json;
      const statusCode = result.status ?? 500;
      const error = toErrorMessage(result.json, "Failed to move subtask");
      if (statusCode >= 500) throw new Error(error);
      return { success: false, error, statusCode };
    }
    movedTaskIds.push(subtask.id);
    if (subtask.subTasks?.length > 0) {
      const nested = await moveAllSubtasksRecursively(
        subtask.subTasks,
        projectId,
        sectionId,
        projectIdentifier,
        subtask.id,
        currentUser,
        agentId,
        teamScope,
        movedTaskIds,
        resolvedSectionTitle
      );
      if (!nested.success) return nested;
    }
  }
  return { success: true };
}

async function handleTeamSwitchForTasks(tasks: Pick<Task, "id" | "userId">[], currentUser: IUser, newProject: any) {
  const userIds = [...new Set(tasks.map((task) => task.userId))];
  if (userIds.length === 0) return;
  const members = await prisma.member_Team.findMany({
    where: { teamId: newProject.teamId, userId: { in: userIds } },
    select: { userId: true },
  });
  const memberIds = new Set(members.map((member) => member.userId));
  const taskIdsToReassign = tasks.filter((task) => !memberIds.has(task.userId)).map((task) => task.id);
  if (taskIdsToReassign.length === 0) return;
  await prisma.task.updateMany({
    where: { id: { in: taskIdsToReassign } },
    data: { userId: currentUser.id },
  });
}

export async function updateDueDateQueue(task: any, oldProjectId: number, newProjectId: number) {
  await cancelDueDateJob(task.id, oldProjectId);
  try {
    if (task.dueDate) {
      const dueDate = new Date(task.dueDate);
      if (dueDate > new Date()) {
        await scheduleDueDateJob(
          { taskId: task.id, projectId: newProjectId },
          subMinutes(dueDate, 0)
        );
      }
    }
  } catch (e) {
    console.log("[moveToDifferentBoard] updateDueDateQueue error:", e);
  }
}

async function updateDueDateQueueRecursively(task: any, oldProjectId: number, newProjectId: number) {
  await updateDueDateQueue(task, oldProjectId, newProjectId);
  if (task.subTasks?.length > 0) {
    await Promise.all(
      task.subTasks.map((st: any) => updateDueDateQueueRecursively(st, oldProjectId, newProjectId))
    );
  }
}

function collectTasksRecursively(task: any): Pick<Task, "id" | "userId">[] {
  return [task, ...(task.subTasks ?? []).flatMap(collectTasksRecursively)];
}

function getAllTaskIdsRecursively(task: any): number[] {
  return collectTasksRecursively(task).map(({ id }) => id);
}

function filterMovedTree(task: any, movedIds: Set<number>): any | null {
  if (!movedIds.has(task.id)) return null;
  const subTasks = (task.subTasks ?? []).map((s: any) => filterMovedTree(s, movedIds)).filter(Boolean);
  return { ...task, subTasks };
}

export async function duplicateTags(taskId: number, newProjectId: number, userId: number, labelIdByValue = new Map<string, string>()) {
  const taskLabels = await prisma.taskLabel.findMany({ where: { taskId }, include: { label: true }, relationLoadStrategy: "join" });
  if (taskLabels.length === 0) return;
  const { HTPR_11158_BOARD_MOVE_LABELS_FLAG, isFeatureEnabled } = await import("@/lib/flags");
  if (await isFeatureEnabled(HTPR_11158_BOARD_MOVE_LABELS_FLAG, userId)) {
    const values = [...new Set(taskLabels.flatMap(({ label }) => (label.value ? [label.value] : [])))];
    const resolved = await prisma.$transaction(async (tx) => {
      const labelIds = new Map<string, string>();
      for (const value of values) {
        const cachedId = labelIdByValue.get(value);
        if (cachedId !== undefined) labelIds.set(value, cachedId);
      }
      const uncachedValues = values.filter((value) => !labelIds.has(value));
      if (uncachedValues.length > 0) {
        const existingLabels = await tx.label.findMany({
          where: { projectId: newProjectId, value: { in: uncachedValues } },
          select: { id: true, value: true },
        });
        for (const row of existingLabels) {
          if (row.value == null || labelIds.has(row.value)) continue;
          labelIds.set(row.value, row.id);
        }
        const missingValues = uncachedValues.filter((value) => !labelIds.has(value));
        if (missingValues.length > 0) {
          const createdLabels = await tx.label.createManyAndReturn({
            data: missingValues.map((value) => ({ value, projectId: newProjectId })),
            select: { id: true, value: true },
          });
          for (const row of createdLabels) {
            if (row.value != null) labelIds.set(row.value, row.id);
          }
        }
      }
      const replacementIds = [...labelIds.values()];
      await tx.taskLabel.createMany({
        data: replacementIds.map((labelId) => ({ taskId, labelId })),
        skipDuplicates: true,
      });
      await tx.taskLabel.deleteMany({
        where: {
          id: { in: taskLabels.map((taskLabel) => taskLabel.id) },
          labelId: { notIn: replacementIds },
        },
      });
      return labelIds;
    });
    for (const [value, labelId] of resolved) labelIdByValue.set(value, labelId);
    return;
  }
  for (const taskLabel of taskLabels) {
    await prisma.taskLabel.delete({ where: { id: taskLabel.id } });
    const value = taskLabel.label.value;
    if (!value) continue;
    const cached = labelIdByValue.get(value);
    if (cached !== undefined) {
      await prisma.taskLabel.create({ data: { taskId, labelId: cached }, select: { id: true } });
      continue;
    }
    const existing = await prisma.label.findFirst({ where: { projectId: newProjectId, value } });
    if (existing) {
      labelIdByValue.set(value, existing.id);
      await prisma.taskLabel.create({ data: { taskId, labelId: existing.id }, select: { id: true } });
      continue;
    }
    const createdLabel = await prisma.label.create({
      data: { value, projectId: newProjectId, task: { create: { taskId } } },
    });
    if (createdLabel?.id != null) labelIdByValue.set(value, createdLabel.id);
  }
}

type BoardMembership = { humanIds: Set<number>; agentIds: Set<string> };

async function getBoardMembership(projectId: number): Promise<BoardMembership> {
  const [project, humanMembers, agentMembers] = await Promise.all([
    prisma.project.findUnique({ where: { id: projectId }, select: { ownerId: true } }),
    prisma.member.findMany({ where: { projectId, status: "Accepted", agentId: null }, select: { userId: true } }),
    prisma.member.findMany({ where: { projectId, status: "Accepted", agentId: { not: null }, agent: { revokedAt: null } }, select: { agentId: true } }),
  ]);
  const humanIds = new Set<number>();
  if (project?.ownerId != null) humanIds.add(project.ownerId);
  for (const member of humanMembers) humanIds.add(member.userId);
  const agentIds = new Set<string>();
  for (const member of agentMembers) if (member.agentId) agentIds.add(member.agentId);
  return { humanIds, agentIds };
}

export async function unAssignMembersNotInNewBoard(taskId: number, newProjectId: number, membership?: BoardMembership) {
  const allowed = membership ?? await getBoardMembership(newProjectId);
  const [assignees, followers, task] = await Promise.all([
    prisma.assignees.findMany({ where: { taskId } }),
    prisma.follower.findMany({ where: { taskId } }),
    prisma.task.findUnique({ where: { id: taskId }, select: { waitingOnUserId: true, waitingOnAgentId: true } }),
  ]);
  const isAllowed = (row: { userId: number; agentId?: string | null }) =>
    row.agentId ? allowed.agentIds.has(row.agentId) : allowed.humanIds.has(row.userId);
  const unallowedAssigneeIds = assignees.filter((a) => !isAllowed(a)).map((a) => a.id);
  const unallowedFollowerIds = followers.filter((f) => !isAllowed(f)).map((f) => f.id);

  if (unallowedAssigneeIds.length > 0) {
    await prisma.assignees.deleteMany({
      where: { id: { in: unallowedAssigneeIds } },
    });
  }

  if (unallowedFollowerIds.length > 0) {
    await prisma.follower.deleteMany({
      where: { id: { in: unallowedFollowerIds } },
    });
  }

  if (assignees.length > 0) await prisma.assignees.updateMany({ where: { taskId }, data: { snoozeUntil: null } });
  const waitingOn: { waitingOnUserId?: null; waitingOnAgentId?: null } = {};
  if (task?.waitingOnUserId != null && !allowed.humanIds.has(task.waitingOnUserId)) waitingOn.waitingOnUserId = null;
  if (task?.waitingOnAgentId != null && !allowed.agentIds.has(task.waitingOnAgentId)) waitingOn.waitingOnAgentId = null;
  if (Object.keys(waitingOn).length > 0) await prisma.task.update({ where: { id: taskId }, data: waitingOn });
}

export async function cleanupTaskAndNestedSubtasks(task: any, newProjectId: number, userId: number) {
  const allTaskIds = getAllTaskIdsRecursively(task);
  const membership = await getBoardMembership(newProjectId);
  await Promise.all(
    allTaskIds.map((taskId) =>
      Promise.all([
        prisma.notification.deleteMany({
          where: {
            OR: [
              { comment: { taskId } },
              { taskId },
              { reaction: { taskId } },
              { assignee: { taskId } },
            ],
          },
        }),
        unAssignMembersNotInNewBoard(taskId, newProjectId, membership),
        prisma.drafts.deleteMany({ where: { taskId } }),
        prisma.reminder.deleteMany({ where: { taskId } }),
      ])
    )
  );
  const labelIdByValue = new Map<string, string>();
  for (const taskId of allTaskIds) await duplicateTags(taskId, newProjectId, userId, labelIdByValue);
}

export interface MoveTaskToDifferentBoardParams {
  taskId: number;
  targetProjectId: number;
  targetSectionId: number;
  currentProjectId: number;
  currentUser: IUser;
  agentId?: string | null;
  teamScope?: AgentTokenTeamScope | null;
  expectedStatus?: Status;
}

export interface MoveTaskToDifferentBoardResult {
  success: boolean;
  task?: any;
  error?: string;
  statusCode?: number;
}

export async function moveTaskToDifferentBoard(
  params: MoveTaskToDifferentBoardParams
): Promise<MoveTaskToDifferentBoardResult> {
  const {
    taskId,
    targetProjectId,
    targetSectionId,
    currentUser,
    agentId,
    teamScope,
    expectedStatus,
  } = params;

  let taskToMove = await getTaskWithNestedSubtasks(taskId);
  if (!taskToMove) {
    return { success: false, error: "Task not found", statusCode: 404 };
  }

  const currentProjectId = taskToMove.projectId;
  const [projectDataResult, canWriteTargetResult, parentAlreadyInTargetResult] = await Promise.allSettled([
    (async () => getProjectData(targetProjectId, currentProjectId, targetSectionId))(),
    (async () => prisma.project.findFirst({
      where: {
        id: targetProjectId,
        ...taskWriteAccessWhere(currentUser.id, agentId, teamScope),
      },
      select: { id: true },
    }))(),
    (async () => taskToMove.parentTaskId && targetProjectId !== currentProjectId
      ? prisma.task.findFirst({
          where: {
            id: taskToMove.parentTaskId,
            projectId: targetProjectId,
            status: { not: "Deleted" as const },
          },
          select: { id: true },
        })
      : null)(),
  ]);
  if (projectDataResult.status === "rejected") throw projectDataResult.reason;
  const { newProject, currentProject, section } = projectDataResult.value;

  if (!newProject) {
    return { success: false, error: "Target project not found", statusCode: 404 };
  }
  if (!section) {
    return { success: false, error: "Target section not found", statusCode: 404 };
  }
  if (canWriteTargetResult.status === "rejected") throw canWriteTargetResult.reason;
  const canWriteTarget = canWriteTargetResult.value;
  if (!canWriteTarget || section.projectId !== targetProjectId) {
    return { success: false, error: "Target project not found", statusCode: 404 };
  }
  if (targetProjectId === taskToMove.projectId) {
    const ranking = await getNewTaskRanking(targetSectionId, targetProjectId);
    const result = await updateTaskSingle(
      {
        id: taskToMove.id,
        sectionId: targetSectionId,
        ranking,
        section: section.section_title ?? "",
        updatedAt: new Date(),
      },
      currentUser,
      agentId,
      { teamScope, expectedStatus }
    );
    if (result.status !== 200) {
      if (isPlanLimitReachedError(result.json)) throw result.json;
      return {
        success: false,
        error: toErrorMessage(result.json, "Failed to update task"),
        statusCode: result.status ?? 500,
      };
    }
    return { success: true, task: result.json };
  }

  const archivedRefusal = await archivedBoardTicketRefusal(newProject, currentUser.id);
  if (archivedRefusal) {
    return { success: false, error: archivedRefusal.message, statusCode: 400 };
  }

  const projectIdentifier = newProject.uniqueIdentifier;
  if (!projectIdentifier) {
    return {
      success: false,
      error: "Target project has no ticket identifier",
      statusCode: 409,
    };
  }

  if (parentAlreadyInTargetResult.status === "rejected") throw parentAlreadyInTargetResult.reason;
  const parentAlreadyInTarget = parentAlreadyInTargetResult.value;

  const movedTaskIds: number[] = [];
  let updatedTask: any;
  let failure: MoveTaskToDifferentBoardResult | null = null;
  let moveError: { error: unknown } | null = null;
  try {
  const result = await moveTaskWithDestinationIdentity({
    taskId: taskToMove.id,
    projectId: targetProjectId,
    sectionId: targetSectionId,
    sectionTitle: section?.section_title ?? "",
    projectIdentifier,
    parentTaskId: parentAlreadyInTarget ? taskToMove.parentTaskId : null,
    currentUser,
    agentId,
    teamScope,
    expectedStatus,
  });
  if (result.status !== 200) {
    if (isPlanLimitReachedError(result.json)) throw result.json;
    return {
      success: false,
      error: toErrorMessage(result.json, "Failed to update task"),
      statusCode: result.status ?? 500,
    };
  }

  updatedTask = result.json;
  movedTaskIds.push(taskToMove.id);

  if (taskToMove.subTasks?.length > 0) {
    const movedSubtasks = await moveAllSubtasksRecursively(
      taskToMove.subTasks,
      targetProjectId,
      targetSectionId,
      projectIdentifier,
      updatedTask.id,
      currentUser,
      agentId,
      teamScope,
      movedTaskIds,
      section?.section_title ?? ""
    );
    if (!movedSubtasks.success) failure = movedSubtasks;
  }
  } catch (error) {
    moveError = { error };
  }

  if (movedTaskIds.length === 0) {
    if (moveError) throw moveError.error;
    return { success: true, task: updatedTask };
  }
  taskToMove = filterMovedTree(taskToMove, new Set(movedTaskIds)) ?? taskToMove;
  const movedIds = getAllTaskIdsRecursively(taskToMove);
  const movedTaskIdFilter = movedIds.length === 1 ? movedIds[0] : { in: movedIds };
  try {
  const isTeamSwitch = currentProject?.teamId !== newProject?.teamId;
  if (isTeamSwitch) {
    await handleTeamSwitchForTasks(collectTasksRecursively(taskToMove), currentUser, newProject);
  }
  await Promise.all([
    detachSplitPageHierarchy(movedIds),
    prisma.estimate.updateMany({ where: { taskId: movedTaskIdFilter }, data: { projectId: targetProjectId, sectionId: targetSectionId } }),
    prisma.priority.updateMany({ where: { taskId: movedTaskIdFilter }, data: { projectId: targetProjectId, sectionId: targetSectionId } }),
    prisma.savedContent.updateMany({ where: { taskId: movedTaskIdFilter, projectId: currentProjectId }, data: { projectId: targetProjectId } }),
    updateDueDateQueueRecursively(taskToMove, currentProjectId, targetProjectId),
    cleanupTaskAndNestedSubtasks(taskToMove, targetProjectId, currentUser.id),
  ]);

  for (const movedTaskId of movedIds) {
    const autoAssigned = await autoAssignForSection({
      taskId: movedTaskId,
      projectId: targetProjectId,
      sectionId: targetSectionId,
      currentUser,
      agentAssignerId: agentId,
    });
    if (autoAssigned !== "ready") {
      console.warn(
        "[task-move-board] column auto-assignment remains pending after the move",
        { taskId: movedTaskId },
      );
    }
  }
  } catch (error) {
    if (!moveError) throw error;
    console.error("[moveToDifferentBoard] cleanup failed after partial move", error);
  }
  if (moveError) throw moveError.error;
  if (failure) return failure;
  return { success: true, task: updatedTask };
}
