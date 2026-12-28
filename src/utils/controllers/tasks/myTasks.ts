import prisma from "@/lib/prisma";
import getAllMinimal from "../projects/getAllMinimal";
import { groupMyTasksByBoard } from "@/lib/myTasksGrouping";
import type { MyTasksBoardTask } from "@/lib/myTasksGrouping";
import type { MyTasksBoardMetadata } from "@/models/MyTasksView";
import { boardAgentVisibilityWhere } from "@/lib/agents/visibility";
import type { UserId } from "@/lib/ids";
import {
  buildMyTasksScopeOr,
  DEFAULT_MY_TASKS_SCOPES,
  effectiveMyTasksScopes,
  type MyTasksScope,
} from "@/lib/myTasksScopes";
import {
  annotateMyTasksSnoozeFields,
  isMyTasksSnoozed,
  nearestFutureSnoozeUntil,
  omitAssigneeSnoozeUntil,
  type MyTasksSnoozeAssignee,
} from "@/lib/myTasksSnooze";
import type { UserId } from "@/lib/ids";

export { groupMyTasksByBoard } from "@/lib/myTasksGrouping";

type GetMyTasksOptions = {
  throwOnError?: boolean;
  snoozeEnabled?: boolean;
  showSnoozed?: boolean;
};

const getMyTasks = async (
  userId: number,
  includeViewMetadata = false,
  scopes: MyTasksScope[] = DEFAULT_MY_TASKS_SCOPES,
  options: GetMyTasksOptions = {},
) => {
  try {
    let snoozeEnabled = false;
    const metadataProjects = includeViewMetadata
      ? (await getAllMinimal(userId, "MyTasks")).json
      : null;
    const projectIds = metadataProjects
      ? metadataProjects.map((project) => project.id)
      : (await getAllMinimal(userId, "IdsAndTitles")).json.map((project) => project.id);
    if (projectIds.length === 0) {
      return {
        sections: [],
        tabs: ["All"],
        boards: [] as MyTasksBoardMetadata[],
        nearestSnoozeUntil: null as string | null,
      };
    }

    const preloadedSections =
      metadataProjects &&
      metadataProjects.every((project) =>
        Array.isArray((project as { section?: unknown }).section),
      )
        ? metadataProjects.flatMap((project) => project.section)
        : null;
    const taskSectionsPromise = includeViewMetadata
      ? preloadedSections !== null
        ? Promise.resolve(preloadedSections)
        : prisma.section.findMany({
            where: { projectId: { in: projectIds }, deleted: false },
            orderBy: [{ projectId: "asc" }, { ranking: "asc" }],
            select: {
              id: true,
              projectId: true,
              section_title: true,
              isDone: true,
            },
          })
      : Promise.resolve([]);

    const scopeOr = buildMyTasksScopeOr(
      userId,
      effectiveMyTasksScopes(scopes),
    );
    const tasks = await prisma.task.findMany({
      relationLoadStrategy: "join",
      where: {
        AND: [
          {
            projectId: { in: projectIds },
            deletedAt: null,
            status: "Normal",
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
        priority: true,
        estimate: true,
        description_: { select: { content: true } },
        assignees: {
          where: {
            OR: [
              { agentId: null },
              { agent: boardAgentVisibilityWhere(userId as UserId) },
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
        taskLabels: { include: { label: true } },
        customFieldValues: {
          select: { fieldId: true, value: true, numericValue: true },
        },
        savedContent: { where: { userId, commentId: null } },
        _count: {
          select: { comments: { where: { creatorId: { not: null } } } },
        },
        notifications: {
          where: { status: "Normal", userId },
          select: { seen: true, id: true, userId: true, taskId: true, type: true },
          take: 1,
          orderBy: { createdAt: "desc" },
        },
      },
    });
    const taskSections = await taskSectionsPromise;
    const sectionsByProjectId = new Map<number, typeof taskSections>();
    for (const section of taskSections) {
      const rows = sectionsByProjectId.get(section.projectId);
      if (rows) rows.push(section);
      else sectionsByProjectId.set(section.projectId, [section]);
    }
    snoozeEnabled = options.snoozeEnabled === true;
    const now = new Date();
    let nearestSnoozeUntil: string | null = null;
    if (snoozeEnabled) {
      const hideActiveSnoozes = options.showSnoozed !== true;
      if (hideActiveSnoozes) {
        nearestSnoozeUntil = nearestFutureSnoozeUntil(
          tasks.flatMap((task) =>
            (task.assignees ?? [])
              .filter(
                (row) =>
                  row.userId === userId &&
                  (row.agentId === null || row.agentId === undefined),
              )
              .map((row) => row.snoozeUntil),
          ),
          now,
        );
        for (let index = tasks.length - 1; index >= 0; index -= 1) {
          const mine = (tasks[index].assignees ?? []).find(
            (row) =>
              row.userId === userId &&
              (row.agentId === null || row.agentId === undefined),
          );
          if (isMyTasksSnoozed(mine?.snoozeUntil, now)) {
            tasks.splice(index, 1);
          }
        }
      }
      const annotated = annotateMyTasksSnoozeFields(
        tasks as Array<(typeof tasks)[number] & { assignees: MyTasksSnoozeAssignee[] }>,
        userId as UserId,
      );
      tasks.length = 0;
      tasks.push(...(annotated as typeof tasks));
    } else {
      for (let index = 0; index < tasks.length; index += 1) {
        const task = tasks[index];
        tasks[index] = {
          ...task,
          assignees: (task.assignees ?? []).map(omitAssigneeSnoozeUntil),
        } as (typeof tasks)[number];
      }
    }
    const sectionById = new Map(taskSections.map((section) => [section.id, section]));
    const sectionByLegacyName = new Map(
      taskSections.map((section) => [
        `${section.projectId}:${section.section_title}`,
        section,
      ]),
    );
    const tasksWithSections = includeViewMetadata
      ? tasks.map((task) => {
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
        })
      : tasks;
    const grouped = groupMyTasksByBoard(
      tasksWithSections as unknown as MyTasksBoardTask[],
    );
    const boards: MyTasksBoardMetadata[] = metadataProjects
      ? metadataProjects.map((project) => {
          const memberMap = new Map<
            number,
            { id: number; displayName: string; photoURL: string | null }
          >();
          const owner = "owner" in project ? project.owner : null;
          if (owner && typeof owner === "object" && owner && "id" in owner) {
            const o = owner as {
              id: number;
              displayName?: string | null;
              photoURL?: string | null;
            };
            memberMap.set(o.id, {
              id: o.id,
              displayName: o.displayName ?? "Unknown",
              photoURL: o.photoURL ?? null,
            });
          }
          const members = "members" in project ? project.members : [];
          if (Array.isArray(members)) {
            for (const row of members) {
              const user = row?.user;
              if (user?.id) {
                memberMap.set(user.id, {
                  id: user.id,
                  displayName: user.displayName ?? "Unknown",
                  photoURL: user.photoURL ?? null,
                });
              }
            }
          }
          return {
            id: project.id,
            title: project.title ?? project.name,
            sections: (sectionsByProjectId.get(project.id) ?? []).map((section) => ({
                id: section.id,
                title: section.section_title,
                isDone: section.isDone,
              })),
            labels: ("labels" in project ? project.labels : []).map((label) => ({
              id: label.id,
              name: label.value ?? "Untitled label",
            })),
            members: [...memberMap.values()],
          };
        })
      : [];

    return { ...grouped, boards, nearestSnoozeUntil };
  } catch (error) {
    console.log("🚀 ~ getMyTasks ~ error:", error);
    if (options.throwOnError) throw error;
    return {
      sections: [],
      tabs: ["All"],
      boards: [] as MyTasksBoardMetadata[],
      nearestSnoozeUntil: null as string | null,
    };
  }
};

export default getMyTasks;
