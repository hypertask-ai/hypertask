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
} from "@/pages/api/queues/duedateQueue";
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
    include: {
      subTasks: { include: { subTasks: true } },
    },
  });
  if (!task) return null;
  if (task.subTasks?.length > 0) {
    const subTasks = await Promise.all(
      task.subTasks.map((st) => getTaskWithNestedSubtasks(st.id, visited))
    );
    task.subTasks = subTasks.filter((subTask) => subTask !== null);
  }
  return task;
}

async function getProjectData(projectId: number, currentProjectId: number, sectionId: number) {
  const [newProject, currentProject, section] = await Promise.all([
    prisma.project.findUnique({ where: { id: projectId } }),
    prisma.project.findUnique({ where: { id: currentProjectId }, select: { teamId: true } }),
    prisma.section.findUnique({ where: { id: sectionId } }),
  ]);
  return { newProject, currentProject, section };
}

async function getNewTaskRanking(sectionId: number, projectId: number) {
  const lastTask = await prisma.task.findFirst({
    where: { sectionId, projectId },
    orderBy: { ranking: "asc" },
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
    include: { links: true },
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
      include: { parentPage: { select: { projectId: true } } },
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
  agentId: string | null | undefined,
  teamScope: AgentTokenTeamScope | null | undefined,
  movedTaskIds: number[],
): Promise<MoveTaskToDifferentBoardResult> {
  const section = await prisma.section.findUnique({ where: { id: sectionId } });
  for (const subtask of subtasks) {
    const result = await moveTaskWithDestinationIdentity({
      taskId: subtask.id,
      projectId,
      sectionId,
      sectionTitle: section?.section_title ?? "",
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
        movedTaskIds
      );
      if (!nested.success) return nested;
    }
  }
  return { success: true };
}

async function checkUserTeamMembership(userId: number, teamId: string) {
  const member = await prisma.member_Team.findFirst({ where: { userId, teamId } });
  return !!member;
}

async function cleanupTaskForTeamSwitch(taskId: number, userId: number, memberCheck: boolean) {
  if (!memberCheck) {
    await prisma.task.update({ where: { id: taskId }, data: { userId } });
  }
}

async function handleTeamSwitchForTaskRecursively(task: any, currentUserId: number, newProject: any) {
  const memberCheck = await checkUserTeamMembership(task.userId, newProject.teamId);
  await cleanupTaskForTeamSwitch(task.id, currentUserId, memberCheck);
  if (task.subTasks?.length > 0) {
    await Promise.all(
      task.subTasks.map((st: any) => handleTeamSwitchForTaskRecursively(st, currentUserId, newProject))
    );
  }
}

async function updateTaskRelatedData(taskId: number, projectId: number, sectionId: number) {
  await Promise.all([
    prisma.estimate.updateMany({ where: { taskId }, data: { projectId, sectionId } }),
    prisma.priority.updateMany({ where: { taskId }, data: { projectId, sectionId } }),
  ]);
}

async function updateTaskRelatedDataRecursively(task: any, projectId: number, sectionId: number) {
  await updateTaskRelatedData(task.id, projectId, sectionId);
  if (task.subTasks?.length > 0) {
    await Promise.all(
      task.subTasks.map((st: any) => updateTaskRelatedDataRecursively(st, projectId, sectionId))
    );
  }
}

async function updateSavedContent(taskId: number, newProjectId: number, oldProjectId: number) {
  await prisma.savedContent.updateMany({
    where: { taskId, projectId: oldProjectId },
    data: { projectId: newProjectId },
  });
}

async function updateAllSavedContentRecursively(task: any, newProjectId: number, oldProjectId: number) {
  await updateSavedContent(task.id, newProjectId, oldProjectId);
  if (task.subTasks?.length > 0) {
    await Promise.all(
      task.subTasks.map((st: any) => updateAllSavedContentRecursively(st, newProjectId, oldProjectId))
    );
  }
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

function getAllTaskIdsRecursively(task: any): number[] {
  const ids = [task.id];
  if (task.subTasks?.length > 0) {
    for (const subtask of task.subTasks) {
      ids.push(...getAllTaskIdsRecursively(subtask));
    }
  }
  return ids;
}

function filterMovedTree(task: any, movedIds: Set<number>): any | null {
  if (!movedIds.has(task.id)) return null;
  return {
    ...task,
    subTasks: (task.subTasks ?? [])
      .map((subtask: any) => filterMovedTree(subtask, movedIds))
      .filter((subtask: any) => subtask !== null),
  };
}

export async function duplicateTags(
  taskId: number,
  newProjectId: number,
  labelIdByValue = new Map<string, number>(),
) {
  const taskLabels = await prisma.taskLabel.findMany({ where: { taskId }, include: { label: true } });
  for (const taskLabel of taskLabels) {
    await prisma.taskLabel.delete({ where: { id: taskLabel.id } });
    const value = taskLabel.label.value;
    let labelId = labelIdByValue.get(value);
    let linkedByCreate = false;
    if (labelId === undefined) {
      const existingLabel = await prisma.label.findFirst({
        where: { projectId: newProjectId, value },
      });
      if (existingLabel) {
        labelId = existingLabel.id;
      } else {
        const createdLabel = await prisma.label.create({
          data: { value, projectId: newProjectId, task: { create: { taskId } } },
        });
        labelId = createdLabel?.id;
        linkedByCreate = true;
      }
      if (labelId != null) labelIdByValue.set(value, labelId);
    }
    if (!linkedByCreate && labelId != null) {
      await prisma.taskLabel.create({ data: { taskId, labelId } });
    }
  }
}

type BoardMembership = {
  humanIds: Set<number>;
  agentIds: Set<string>;
} | null;

async function getBoardMembership(projectId: number): Promise<BoardMembership> {
  const projectModel = prisma.project as any;
  const memberModel = prisma.member as any;
  const [project, humanMembers, agentMembers] = await Promise.all([
    projectModel?.findUnique
      ? projectModel.findUnique({ where: { id: projectId }, select: { ownerId: true } })
      : Promise.resolve(null),
    memberModel?.findMany
      ? memberModel.findMany({
          where: { projectId, status: "Accepted", agentId: null },
          select: { userId: true },
        })
      : Promise.resolve([]),
    memberModel?.findMany
      ? memberModel.findMany({
          where: {
            projectId,
            status: "Accepted",
            agentId: { not: null },
            agent: { revokedAt: null },
          },
          select: { agentId: true },
        })
      : Promise.resolve([]),
  ]);
  const humanIds = new Set<number>();
  if (project?.ownerId != null) humanIds.add(project.ownerId);
  for (const member of humanMembers) humanIds.add(member.userId);
  const agentIds = new Set<string>();
  for (const member of agentMembers) {
    if (member.agentId) agentIds.add(member.agentId);
  }
  return { humanIds, agentIds };
}

export async function unAssignMembersNotInNewBoard(
  taskId: number,
  newProjectId: number,
  membership?: BoardMembership,
) {
  const allowed = membership === undefined ? await getBoardMembership(newProjectId) : membership;
  if (!allowed) return;
  const [assignees, followers, task] = await Promise.all([
    prisma.assignees.findMany({ where: { taskId } }),
    prisma.follower.findMany({ where: { taskId } }),
    prisma.task.findUnique({
      where: { id: taskId },
      select: { waitingOnUserId: true, waitingOnAgentId: true },
    }),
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

  if (assignees.length > 0) {
    await prisma.assignees.updateMany({
      where: { taskId },
      data: { snoozeUntil: null },
    });
  }

  const waitingOnPatch: { waitingOnUserId?: null; waitingOnAgentId?: null } = {};
  if (task?.waitingOnUserId != null && !allowed.humanIds.has(task.waitingOnUserId)) {
    waitingOnPatch.waitingOnUserId = null;
  }
  if (task?.waitingOnAgentId != null && !allowed.agentIds.has(task.waitingOnAgentId)) {
    waitingOnPatch.waitingOnAgentId = null;
  }
  if (Object.keys(waitingOnPatch).length > 0) {
    await prisma.task.update({ where: { id: taskId }, data: waitingOnPatch });
  }
}

export async function cleanupTaskAndNestedSubtasks(task: any, newProjectId: number) {
  const allTaskIds = getAllTaskIdsRecursively(task);
  const membership = await getBoardMembership(newProjectId);
  for (const taskId of allTaskIds) {
    await Promise.all([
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
    ]);
  }
  const labelIdByValue = new Map<string, number>();
  for (const taskId of allTaskIds) {
    await duplicateTags(taskId, newProjectId, labelIdByValue);
  }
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

  const taskToMove = await getTaskWithNestedSubtasks(taskId);
  if (!taskToMove) {
    return { success: false, error: "Task not found", statusCode: 404 };
  }

  const currentProjectId = taskToMove.projectId;
  const { newProject, currentProject, section } = await getProjectData(
    targetProjectId,
    currentProjectId,
    targetSectionId
  );

  if (!newProject) {
    return { success: false, error: "Target project not found", statusCode: 404 };
  }
  if (!section) {
    return { success: false, error: "Target section not found", statusCode: 404 };
  }
  const canWriteTarget = await prisma.project.findFirst({
    where: {
      id: targetProjectId,
      ...taskWriteAccessWhere(currentUser.id, agentId, teamScope),
    },
    select: { id: true },
  });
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

  const parentAlreadyInTarget = taskToMove.parentTaskId
    ? await prisma.task.findFirst({
        where: {
          id: taskToMove.parentTaskId,
          projectId: targetProjectId,
          status: { not: "Deleted" as const },
        },
        select: { id: true },
      })
    : null;

  const movedTaskIds: number[] = [];
  let updatedTask: any = undefined;
  let failure: MoveTaskToDifferentBoardResult | null = null;
  let thrown: unknown = undefined;
  let caught = false;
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
        movedTaskIds
      );
      if (!movedSubtasks.success) failure = movedSubtasks;
    }
  } catch (error) {
    caught = true;
    thrown = error;
  }

  const movedTree = filterMovedTree(taskToMove, new Set(movedTaskIds));
  if (movedTree) {
    try {
      await detachSplitPageHierarchy(getAllTaskIdsRecursively(movedTree));

      const isTeamSwitch = currentProject?.teamId !== newProject?.teamId;
      if (isTeamSwitch) {
        await handleTeamSwitchForTaskRecursively(movedTree, currentUser.id, newProject);
      }
      await Promise.all([
        updateTaskRelatedDataRecursively(movedTree, targetProjectId, targetSectionId),
        updateDueDateQueueRecursively(movedTree, currentProjectId, targetProjectId),
        updateAllSavedContentRecursively(movedTree, targetProjectId, currentProjectId),
        cleanupTaskAndNestedSubtasks(movedTree, targetProjectId),
      ]);

      for (const movedTaskId of getAllTaskIdsRecursively(movedTree)) {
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
      if (!caught) throw error;
      console.error("[moveToDifferentBoard] cleanup failed after partial move", error);
    }
  }
  if (caught) throw thrown;
  if (failure) return failure;
  return { success: true, task: updatedTask };
}
