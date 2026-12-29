import prisma from "@/lib/prisma";
import { startOfDay } from "date-fns";
import { extraMinimalProjectWhere } from "../projects/getAllMinimal";
import { boardAgentVisibilityWhere } from "@/lib/agents/visibility";
import {
  annotateMyTasksSnoozeFields,
  omitAssigneeSnoozeUntil,
  type MyTasksSnoozeAssignee,
} from "@/lib/myTasksSnooze";
import { myTasksDayBounds } from "@/lib/myTasksTimeZone";
import type { ApplyMyTasksViewOptions, MyTasksTask } from "@/lib/myTasksFiltering";
import {
  overdueCountsFromAuthorizedTasks,
  type MyTasksScopeMembership,
  type MyTasksViewOverdueCounts,
} from "@/lib/myTasksOverdueCounts";
import {
  DEFAULT_MY_TASKS_SCOPES,
  buildMyTasksScopeOr,
  effectiveMyTasksScopes,
  type MyTasksScope,
} from "@/lib/myTasksScopes";
import type { TaskId, UserId } from "@/lib/ids";
import { listRunning } from "@/lib/timeTracking";
import type { IFilterRuntimeContext } from "@/models/Filters/model";
import {
  parseMyTasksViewConfig,
  type MyTasksSavedView,
} from "@/models/MyTasksView";

const taskIdsForScope = async (
  userId: UserId,
  taskIds: number[],
  scope: MyTasksScope,
): Promise<Set<TaskId>> => {
  if (taskIds.length === 0) return new Set();
  const scopeOr = buildMyTasksScopeOr(userId, [scope]);
  const rows = await prisma.task.findMany({
    where: { id: { in: taskIds }, OR: scopeOr },
    select: { id: true },
  });
  return new Set(rows.map((row) => row.id as TaskId));
};

export async function loadMyTasksScopeMembership(
  userId: UserId,
  taskIds: number[],
  neededScopes?: MyTasksScope[],
): Promise<MyTasksScopeMembership> {
  if (taskIds.length === 0) {
    return {
      userId,
      watchingIds: new Set<TaskId>(),
      mentionedIds: new Set<TaskId>(),
    };
  }
  const wantsWatching = !neededScopes || neededScopes.includes("watching");
  const wantsMentioned = !neededScopes || neededScopes.includes("mentioned");
  const [watchingIds, mentionedIds] = await Promise.all([
    wantsWatching
      ? taskIdsForScope(userId, taskIds, "watching")
      : Promise.resolve(new Set<TaskId>()),
    wantsMentioned
      ? taskIdsForScope(userId, taskIds, "mentioned")
      : Promise.resolve(new Set<TaskId>()),
  ]);
  return { userId, watchingIds, mentionedIds };
}

const emptyCountsForViews = (
  views: MyTasksSavedView[],
): MyTasksViewOverdueCounts => {
  const byViewId: Record<number, number> = {};
  for (const view of views) byViewId[view.id] = 0;
  return { all: 0, byViewId };
};

export type GetMyTasksOverdueCountsArgs = {
  userId: number;
  views?: MyTasksSavedView[];
  viewsPromise?: Promise<MyTasksSavedView[]>;
  snoozeEnabled: boolean;
  applyFilterSettings: boolean;
  now?: Date;
  timeZone?: string;
};

export async function getMyTasksOverdueCounts(
  args: GetMyTasksOverdueCountsArgs,
): Promise<MyTasksViewOverdueCounts> {
  const now = args.now ?? new Date();
  const overdueCutoff = args.timeZone
    ? myTasksDayBounds(now, args.timeZone).todayStart
    : startOfDay(now);
  const viewsPromise = args.viewsPromise ?? Promise.resolve(args.views ?? []);
  const [projects, running, views] = await Promise.all([
    prisma.project.findMany({
      where: extraMinimalProjectWhere(args.userId),
      select: { id: true },
    }),
    listRunning(args.userId as UserId),
    viewsPromise,
  ]);
  const parsedViews = views.map((view) =>
    parseMyTasksViewConfig(view.config),
  );
  const neededScopeSet = new Set<MyTasksScope>(
    effectiveMyTasksScopes(DEFAULT_MY_TASKS_SCOPES),
  );
  for (const config of parsedViews) {
    for (const scope of effectiveMyTasksScopes(
      config.scopes ?? DEFAULT_MY_TASKS_SCOPES,
    )) {
      neededScopeSet.add(scope);
    }
  }
  const neededScopes = [...neededScopeSet];
  const scopeOr = buildMyTasksScopeOr(args.userId as UserId, neededScopes);
  const needsRichRelations = parsedViews.some((config) => {
    const filters = config.filters;
    return (
      filters.priorityIds.length > 0 ||
      filters.labelIds.length > 0 ||
      filters.sizeIds.length > 0 ||
      filters.starred !== null ||
      (args.applyFilterSettings &&
        Boolean(
          config.filterSettings &&
            Object.keys(config.filterSettings).length > 0,
        ))
    );
  });
  const projectIds = projects.map((project) => project.id);
  if (projectIds.length === 0) {
    return emptyCountsForViews(views);
  }

  const overdueTasks = await prisma.task.findMany({
    relationLoadStrategy: "join",
    where: {
      AND: [
        {
          projectId: { in: projectIds },
          deletedAt: null,
          status: "Normal",
          dueDate: { lt: overdueCutoff },
        },
        { OR: scopeOr },
      ],
    },
    omit: { description: true, descriptionJson: true },
    include: {
      project: {
        select: {
          id: true,
          title: true,
          uniqueIdentifier: true,
          timeTrackingEnabled: true,
          stalenessEnabled: true,
          staleWarnDays: true,
          staleHotDays: true,
        },
      },
      assignees: {
        where: {
          OR: [
            { agentId: null },
            { agent: boardAgentVisibilityWhere(args.userId as UserId) },
          ],
        },
        include: {
          user: {
            select: {
              id: true,
              displayName: true,
              photoURL: true,
              email: true,
            },
          },
          agent: {
            select: {
              id: true,
              userId: true,
              displayName: true,
              photoURL: true,
            },
          },
        },
      },
      ...(needsRichRelations
        ? {
            priority: true,
            estimate: true,
            description_: { select: { content: true } },
            taskLabels: { include: { label: true } },
            customFieldValues: {
              select: { fieldId: true, value: true, numericValue: true },
            },
            savedContent: {
              where: { userId: args.userId, commentId: null },
            },
            _count: {
              select: { comments: { where: { creatorId: { not: null } } } },
            },
            notifications: {
              where: { status: "Normal", userId: args.userId },
              select: {
                seen: true,
                id: true,
                userId: true,
                taskId: true,
                type: true,
              },
              take: 1,
              orderBy: { createdAt: "desc" },
            },
          }
        : {}),
    },
  });
  if (overdueTasks.length === 0) {
    return emptyCountsForViews(views);
  }

  const overdueProjectIds = [
    ...new Set(overdueTasks.map((task) => task.projectId)),
  ];
  const [sections, membership] = await Promise.all([
    prisma.section.findMany({
      where: { projectId: { in: overdueProjectIds }, deleted: false },
      orderBy: [{ projectId: "asc" }, { ranking: "asc" }],
      select: {
        id: true,
        projectId: true,
        section_title: true,
        isDone: true,
      },
    }),
    loadMyTasksScopeMembership(
      args.userId as UserId,
      overdueTasks.map((task) => task.id),
      neededScopes,
    ),
  ]);

  const annotatedTasks = args.snoozeEnabled
    ? annotateMyTasksSnoozeFields(
        overdueTasks as Array<(typeof overdueTasks)[number] & { assignees: MyTasksSnoozeAssignee[] }>,
        args.userId as UserId,
      )
    : overdueTasks.map((task) => ({
        ...task,
        assignees: (task.assignees ?? []).map(omitAssigneeSnoozeUntil),
      }));
  const sectionById = new Map(
    sections.map((section) => [section.id, section]),
  );
  const sectionByLegacyName = new Map(
    sections.map((section) => [
      `${section.projectId}:${section.section_title}`,
      section,
    ]),
  );
  const tasksWithSections = annotatedTasks.map((task) => {
    const taskSection =
      (task.sectionId ? sectionById.get(task.sectionId) : undefined) ??
      sectionByLegacyName.get(`${task.projectId}:${task.section}`) ??
      null;
    return {
      ...task,
      myTasksSection: taskSection
        ? { id: taskSection.id, isDone: taskSection.isDone }
        : null,
    };
  });
  const runtimeContext: IFilterRuntimeContext = {
    runningTaskIds: new Set(running.map((entry) => entry.taskId)),
  };
  const options: ApplyMyTasksViewOptions = {
    applyFilterSettings: args.applyFilterSettings,
    runtimeContext,
    timeZone: args.timeZone,
  };
  return overdueCountsFromAuthorizedTasks(
    tasksWithSections as unknown as MyTasksTask[],
    views,
    membership,
    now,
    options,
  );
}
