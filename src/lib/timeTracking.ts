import type { AgentTokenTeamScope } from '@/lib/mcp/auth/types';
import { agentScopeEnforced, recordAgentBoardScopeMiss } from "@/lib/auth/agentScope";
import prisma from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { elapsedSeconds, resumedStartedAt } from "@/lib/timeDuration";
import { broadcastTimeChange } from "@/lib/realtime/server";
import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_11134_WITH_PROJECT_ACCESS_FLAG } from "@/lib/flags/definitions/htpr-11134-with-project-access";
import { getProjectWhere, withProjectAccess } from "@/utils/controllers/projects/getAllIncludes";
import { manualEntryTimes } from "@/lib/timeManualEntry";
import isProjectAdmin from "@/utils/controllers/projects/isProjectAdmin";
import type { UserId, AgentId, TeamId, ProjectId, TaskId } from "@/lib/ids";
import {
  createTimeEntryOnActiveBoard,
  deleteTimeEntryOnActiveBoard,
  pauseTimerOnActiveBoard,
  resumeTimerOnActiveBoard,
  startTimerOnActiveBoard,
  stopTimerOnAccessibleBoard,
  TimeTrackingDisabledError,
  type TimeWriteClient,
  updateTimeEntryOnActiveBoard,
} from "@/lib/timeEntryWriter";

const normalizeNote = (note?: string | null) => {
  if (note !== undefined && note !== null && typeof note !== "string") {
    throw new RangeError("note must be a string or null");
  }
  return note?.trim().slice(0, 500) || null;
};

export { TimeTrackingDisabledError } from "@/lib/timeEntryWriter";

export { elapsedSeconds, resumedStartedAt, stoppedAt } from "@/lib/timeDuration";

type BoardTimeTotalRow = {
  taskId: TaskId | number;
  totalSeconds: bigint;
};

export async function boardTimeSummary(userId: UserId | number, projectId: ProjectId | number) {
  const project = await prisma.project.findFirst({
    where: {
      id: projectId,
      status: "Normal",
      ...getProjectWhere(userId),
    },
    select: { showTimeTotals: true, timeTrackingEnabled: true },
  });
  if (!project) return null;

  const calculatedAt = new Date();
  const [runningEntries, totalRows] = await Promise.all([
    project.timeTrackingEnabled
      ? prisma.timeEntry.findMany({
          relationLoadStrategy: "join",
          where: {
            endedAt: null,
            task: { projectId, status: "Normal" },
          },
          select: {
            taskId: true,
            startedAt: true,
            pausedAt: true,
            user: { select: { displayName: true } },
          },
          orderBy: { startedAt: "asc" },
        })
      : Promise.resolve([]),
    project.timeTrackingEnabled && project.showTimeTotals
      ? prisma.$queryRaw<BoardTimeTotalRow[]>(Prisma.sql`
          SELECT
            entries."taskId" AS "taskId",
            SUM(
              FLOOR(
                GREATEST(
                  0,
                  EXTRACT(
                    EPOCH FROM (
                      COALESCE(entries."endedAt", entries."pausedAt", ${calculatedAt})
                      - entries."startedAt"
                    )
                  )
                )
              )
            )::bigint AS "totalSeconds"
          FROM "TimeEntry" entries
          INNER JOIN "Task" tasks ON tasks."id" = entries."taskId"
          WHERE tasks."projectId" = ${projectId}
            AND tasks."status" = 'Normal'
          GROUP BY entries."taskId"
        `)
      : Promise.resolve([]),
  ]);

  const entriesByTask = new Map<
    number,
    {
      taskId: TaskId | number;
      totalSeconds: number;
      runningEntries: Array<{
        pausedAt: Date | null;
        startedAt: Date;
        userName: string;
      }>;
    }
  >();

  for (const row of totalRows) {
    entriesByTask.set(row.taskId, {
      taskId: row.taskId,
      totalSeconds: Number(row.totalSeconds),
      runningEntries: [],
    });
  }
  for (const entry of runningEntries) {
    const summary = entriesByTask.get(entry.taskId) ?? {
      taskId: entry.taskId,
      totalSeconds: 0,
      runningEntries: [],
    };
    summary.runningEntries.push({
      pausedAt: entry.pausedAt,
      startedAt: entry.startedAt,
      userName: entry.user.displayName ?? "Unknown user",
    });
    entriesByTask.set(entry.taskId, summary);
  }

  return {
    calculatedAt,
    enabled: project.timeTrackingEnabled,
    showTimeTotals: project.showTimeTotals,
    entries: [...entriesByTask.values()],
  };
}

function notifyTimeChange(taskId: TaskId | number, projectId?: ProjectId | number) {
  void (async () => {
    const project =
      projectId ??
      (
        await prisma.task.findUnique({
          where: { id: taskId },
          select: { projectId: true },
        })
      )?.projectId;
    await broadcastTimeChange(taskId, project);
  })().catch((error: unknown) => {
    console.warn("[timeTracking] Could not broadcast the time change", error instanceof Error ? error.message : "unknown");
  });
}

const timeWriteClient: TimeWriteClient = {
  $transaction: (operation, options) =>
    prisma.$transaction((tx) => operation(tx), options),
};

export async function startTimer(
  userId: UserId | number,
  taskId: TaskId | number,
  agentId?: AgentId | string | null,
  teamScope?: AgentTokenTeamScope | null,
) {
  const started = await startTimerOnActiveBoard(
    timeWriteClient,
    userId,
    taskId,
    getProjectWhere(userId, agentId, teamScope)
  );
  notifyTimeChange(taskId, started.projectId);
  return started.entry;
}

export async function stopTimer(
  userId: UserId | number,
  taskId: TaskId | number,
  agentId?: AgentId | string | null,
  teamScope?: AgentTokenTeamScope | null,
) {
  const entry = await stopTimerOnAccessibleBoard(
    timeWriteClient,
    userId,
    taskId,
    getProjectWhere(userId, agentId, teamScope)
  );
  if (!entry) return null;
  notifyTimeChange(taskId);
  return entry;
}

export async function pauseTimer(
  userId: UserId | number,
  taskId: TaskId | number,
  agentId?: AgentId | string | null,
  teamScope?: AgentTokenTeamScope | null,
) {
  const entry = await pauseTimerOnActiveBoard(
    timeWriteClient,
    userId,
    taskId,
    getProjectWhere(userId, agentId, teamScope)
  );
  if (!entry) return null;
  notifyTimeChange(taskId);
  return entry;
}

export async function resumeTimer(
  userId: UserId | number,
  taskId: TaskId | number,
  agentId?: AgentId | string | null,
  teamScope?: AgentTokenTeamScope | null,
) {
  const entry = await resumeTimerOnActiveBoard(
    timeWriteClient,
    userId,
    taskId,
    getProjectWhere(userId, agentId, teamScope)
  );
  if (!entry) return null;
  notifyTimeChange(taskId);
  return entry;
}

export async function logMinutes(
  userId: UserId | number,
  taskId: TaskId | number,
  minutes: number,
  agentId?: AgentId | string | null,
  date?: string,
  timezoneOffsetMinutes?: number,
  note?: string | null,
  teamScope?: AgentTokenTeamScope | null,
) {
  if (!Number.isInteger(minutes) || minutes <= 0 || minutes > 1440) {
    throw new RangeError("Minutes must be an integer from 1 to 1440");
  }

  const now = new Date();
  const { startedAt, endedAt } = date === undefined
    ? { startedAt: new Date(now.getTime() - minutes * 60 * 1000), endedAt: now }
    : manualEntryTimes(date, minutes, timezoneOffsetMinutes);

  const entry = await createTimeEntryOnActiveBoard(
    timeWriteClient,
    {
      userId,
      taskId,
      note: normalizeNote(note),
      startedAt,
      endedAt,
    },
    getProjectWhere(userId, agentId, teamScope)
  );
  notifyTimeChange(taskId);
  return entry;
}

export async function createManualEntry(
  userId: UserId | number,
  taskId: TaskId | number,
  date: string,
  minutes: number,
  timezoneOffsetMinutes?: number,
  note?: string | null,
  teamScope?: AgentTokenTeamScope | null,
) {
  const { startedAt, endedAt } = manualEntryTimes(
    date,
    minutes,
    timezoneOffsetMinutes
  );

  const entry = await createTimeEntryOnActiveBoard(
    timeWriteClient,
    {
      userId,
      taskId,
      note: normalizeNote(note),
      startedAt,
      endedAt,
    },
    getProjectWhere(userId, null, teamScope)
  );
  notifyTimeChange(taskId);
  return entry;
}

export async function listRunning(userId: UserId | number, agentId?: AgentId | string | null, teamScope?: AgentTokenTeamScope | null) {
  const entries = await prisma.timeEntry.findMany({
    relationLoadStrategy: "join",
    where: {
      userId,
      endedAt: null,
      task: {
        status: { not: "Deleted" },
        project: {
          ...getProjectWhere(userId, agentId && agentScopeEnforced() ? agentId : null, teamScope),
          status: { in: ["Normal", "Archive"] },
        },
      },
    },
    orderBy: { startedAt: "asc" },
    include: {
      task: {
        select: {
          id: true,
          uniqueIndex: true,
          title: true,
          projectId: true,
          ticketNumber: true,
          project: { select: { title: true } },
        },
      },
    },
  });

  entries.forEach(entry => recordAgentBoardScopeMiss(entry.task.projectId, "read"));
  return entries.map(({ task, ...entry }) => ({
    ...entry,
    task: {
      ...task,
      project: { name: task.project.title },
    },
  }));
}

export async function listEntries(userId: UserId | number, taskId: TaskId | number) {
  const task = await prisma.task.findFirst({
    where: {
      id: taskId,
      project: { ...getProjectWhere(userId), status: "Normal" },
    },
    select: { id: true, projectId: true },
  });

  if (!task) return null;

  const [entries, canManage] = await Promise.all([
    prisma.timeEntry.findMany({
      relationLoadStrategy: "join",
      where: { taskId },
      orderBy: { startedAt: "desc" },
      include: {
        user: { select: { displayName: true } },
      },
    }),
    isProjectAdmin(userId, task.projectId),
  ]);

  return {
    canManage,
    entries: entries.map(({ user, ...entry }) => ({
      ...entry,
      userName: user.displayName ?? "Unknown user",
    })),
  };
}

export async function listReport(
  userId: UserId | number,
  options: {
    agentId?: AgentId | string | null;
    teamScope?: AgentTokenTeamScope | null;
    teamId?: TeamId | string;
    boardId?: number;
    boardIds?: number[];
    taskId?: TaskId | number;
    filterUserId?: number;
    filterUserIds?: number[];
    from?: Date;
    to?: Date;
    runningOnly?: boolean;
    adminProjectIds?: number[];
  } = {}
) {
  const adminProjectIds = options.adminProjectIds ??
    (await administeredProjectIds(userId, {
      teamId: options.teamId,
      agentId: options.agentId, teamScope: options.teamScope,
      boardIds: options.boardIds ?? (options.boardId ? [options.boardId] : undefined),
    }));
  const adminSet = new Set(adminProjectIds);
  const seesOthers = adminProjectIds.length > 0;

  const entries = await prisma.timeEntry.findMany({
    relationLoadStrategy: "join",
    where: {
      ...(options.taskId ? { taskId: options.taskId } : {}),
      ...(seesOthers
        ? options.filterUserIds?.length
          ? { userId: { in: options.filterUserIds } }
          : options.filterUserId
            ? { userId: options.filterUserId }
            : {}
        :
          { userId }),
      ...(options.from || options.to
        ? {
            startedAt: {
              ...(options.from ? { gte: options.from } : {}),
              ...(options.to ? { lte: options.to } : {}),
            },
          }
        : {}),
      ...(options.runningOnly ? { endedAt: null } : {}),
      ...(adminProjectIds.length
        ? { OR: [{ userId }, { task: { projectId: { in: adminProjectIds } } }] }
        : {}),
      task: {
        status: { not: "Deleted" },
        ...(options.boardIds?.length
          ? { projectId: { in: options.boardIds } }
          : options.boardId
            ? { projectId: options.boardId }
            : {}),
        project: {
          ...getProjectWhere(userId, options.agentId && agentScopeEnforced() ? options.agentId : null, options.teamScope),
          status: { in: ["Normal", "Archive"] },
          ...(options.teamId ? { teamId: options.teamId } : {}),
        },
      },
    },
    include: {
      task: {
        select: {
          id: true,
          uniqueIndex: true,
          ticketNumber: true,
          title: true,
          projectId: true,
          project: { select: { title: true } },
        },
      },
      user: { select: { displayName: true } },
    },
    orderBy: [
      { endedAt: { sort: "asc", nulls: "first" } },
      { startedAt: "desc" },
      { id: "asc" },
    ],
    take: 1000,
  });

  entries.sort((a, b) => {
    const runningDifference = Number(a.endedAt !== null) - Number(b.endedAt !== null);
    return runningDifference || b.startedAt.getTime() - a.startedAt.getTime() || a.id - b.id;
  });

  entries.forEach(entry => recordAgentBoardScopeMiss(entry.task.projectId, "read"));
  const manageableProjectIds = adminSet;

  return entries.map(({ task, user, ...entry }) => ({
    id: entry.id,
    taskId: entry.taskId,
    userId: entry.userId,
    userName: user.displayName ?? "Unknown user",
    note: entry.note,
    task: {
      uniqueIndex: task.uniqueIndex,
      ticketNumber: task.ticketNumber,
      title: task.title,
      projectId: task.projectId,
      projectName: task.project.title,
    },
    startedAt: entry.startedAt,
    endedAt: entry.endedAt,
    pausedAt: entry.pausedAt,
    createdAt: entry.createdAt,
    seconds: elapsedSeconds(entry.startedAt, entry.endedAt, entry.pausedAt),
    canManage: manageableProjectIds.has(task.projectId),
  }));
}

export async function administeredProjectIds(
  userId: UserId | number,
  scope: { teamId?: TeamId | string; boardIds?: number[]; agentId?: AgentId | string | null; teamScope?: AgentTokenTeamScope | null } = {}
) {
  const access = getProjectWhere(userId, scope.agentId, scope.teamScope);
  const administered: Prisma.ProjectWhereInput = {
    status: { in: ["Normal", "Archive"] },
    ...(scope.boardIds?.length ? { id: { in: scope.boardIds } } : {}),
    ...(scope.teamId ? { teamId: scope.teamId } : {}),
    OR: [
      { ownerId: userId },
      {
        members: {
          some: { userId, status: "Accepted", agentId: null, role: "Admin" },
        },
      },
    ],
  };
  const where = (await isFeatureEnabled(HTPR_11134_WITH_PROJECT_ACCESS_FLAG, userId))
    ? withProjectAccess(access, administered)
    : { ...access, ...administered };
  const projects = await prisma.project.findMany({
    where,
    select: { id: true },
  });
  return projects.map((project) => project.id);
}

export async function updateEntry(
  userId: UserId | number,
  entryId: number,
  minutes?: number,
  date?: string,
  timezoneOffsetMinutes?: number,
  note?: string | null,
  agentId?: AgentId | string | null,
  teamScope?: AgentTokenTeamScope | null,
) {
  if (minutes !== undefined && (!Number.isInteger(minutes) || minutes <= 0 || minutes > 1440)) {
    throw new RangeError("Minutes must be an integer from 1 to 1440");
  }
  if (minutes === undefined && date === undefined && note === undefined) {
    throw new RangeError("Provide at least one of minutes, date, or note");
  }
  const normalizedNote = note !== undefined ? normalizeNote(note) : undefined;

  const result = await updateTimeEntryOnActiveBoard(
    timeWriteClient,
    { userId, entryId, projectWhere: getProjectWhere(userId, agentId, teamScope) },
    (entry) => {
      const startedAt = date === undefined
        ? entry.startedAt
        : manualEntryTimes(date, minutes ?? 1, timezoneOffsetMinutes).startedAt;
      const duration = minutes === undefined
        ? entry.endedAt!.getTime() - entry.startedAt.getTime()
        : minutes * 60 * 1000;
      return {
        ...(minutes !== undefined || date !== undefined
          ? { startedAt, endedAt: new Date(startedAt.getTime() + duration) }
          : {}),
        ...(normalizedNote !== undefined ? { note: normalizedNote } : {}),
      };
    }
  );
  if (!result) return null;

  notifyTimeChange(result.entry.taskId, result.projectId);
  const { user, ...updated } = result.entry;
  return {
    ...updated,
    userName: user.displayName ?? "Unknown user",
  };
}

export async function deleteEntry(
  userId: UserId | number,
  entryId: number,
  agentId?: AgentId | string | null,
  teamScope?: AgentTokenTeamScope | null,
) {
  const result = await deleteTimeEntryOnActiveBoard(timeWriteClient, {
    userId,
    entryId,
    projectWhere: getProjectWhere(userId, agentId, teamScope),
  });
  if (!result) return null;

  notifyTimeChange(result.taskId, result.projectId);
  return true;
}

export async function taskSummary(userId: UserId | number, taskId: TaskId | number, agentId?: AgentId | string | null, teamScope?: AgentTokenTeamScope | null) {
  const select = { project: { select: { status: true, timeTrackingEnabled: true } } } as const;
  const task = teamScope != null
    ? await prisma.task.findFirst({ where: { id: taskId, project: getProjectWhere(userId, agentId, teamScope) }, select })
    : await prisma.task.findUnique({ where: { id: taskId }, select });
  if (teamScope != null && !task) throw new TimeTrackingDisabledError();
  const entries = await prisma.timeEntry.findMany({
    where: {
      taskId,
      ...(teamScope != null ? { task: { project: getProjectWhere(userId, agentId, teamScope) } } : {}),
      ...(task?.project.status === "Normal" ? {} : { endedAt: null }),
    },
    orderBy: { startedAt: "asc" },
  });
  const now = new Date();
  const runningEntry =
    entries.find((entry) => entry.userId === userId && entry.endedAt === null) ?? null;
  const activeRunningEntryCount = entries.filter(
    (entry) => entry.endedAt === null && entry.pausedAt === null
  ).length;

  return {
    enabled:
      task?.project.status === "Normal" && task.project.timeTrackingEnabled,
    runningEntry,
    activeRunningEntryCount,
    myTotalSeconds: entries
      .filter((entry) => entry.userId === userId)
      .reduce(
        (total, entry) =>
          total + elapsedSeconds(entry.startedAt, entry.endedAt, entry.pausedAt, now),
        0
      ),
    taskTotalSeconds: entries.reduce(
      (total, entry) =>
        total + elapsedSeconds(entry.startedAt, entry.endedAt, entry.pausedAt, now),
      0
    ),
    otherEntriesSeconds: entries.reduce(
      (total, entry) =>
        entry.id === runningEntry?.id
          ? total
          : total + elapsedSeconds(entry.startedAt, entry.endedAt, entry.pausedAt, now),
      0
    ),
  };
}
