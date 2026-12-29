import type { UserId } from "@/lib/ids";
import { stripForeignTaskRelations } from "@/lib/tasks/sameBoardRelations";
import prisma from "@/lib/prisma";
import { teamBillingSnapshotSelect } from "@/lib/ai/teamBillingSnapshotSelect";
import { attachAgentStatus } from "@/utils/controllers/tasks/attachAgentStatus";
import {
  getBoardTaskInclude,
  getProjectIncludeWithoutTasks,
  getProjectViewInclude,
  getProjectWhere,
  getTaskWhere,
  projectBootstrapSelect,
  taskBoardOmit,
} from "./getAllIncludes";
import { sanitizeProjectBoardFilters } from "@/utils/helperFunctions/Views/BoardFilterSanitizer";
import { boardDefaultShowsSubtasks } from "@/lib/savedViews/boardDefaultSubtasks";
import { attachWaitingOnUsers, type WaitingOnUserSummary } from "@/utils/controllers/tasks/attachWaitingOnUsers";
import {
  attachOpenBlockingTasks,
  type PreloadedSectionsByProject,
  type TaskWithBlockingRelations,
} from "@/utils/controllers/tasks/attachOpenBlockingTasks";

type AgentStatusRead = ReturnType<typeof attachAgentStatus>;

type WaitingAgentFields = {
  waitingOnUser: WaitingOnUserSummary | null;
  waitingOnAgent?: { id: string; displayName: string | null; photoURL: string | null } | null;
  waitingOnAgentId?: string | null;
};

const withAgentStatus = <T extends { id: number }>(tasks: T[], rows: Awaited<AgentStatusRead>) => {
  const agentStatusById = new Map(
    rows.filter((row) => "agentStatus" in row).map((row) => [row.id, row.agentStatus]),
  );
  return tasks.map((task) =>
    agentStatusById.has(task.id) ? { ...task, agentStatus: agentStatusById.get(task.id) ?? null } : task,
  );
};

const preloadedSectionsFor = (
  project: { id: number; section?: unknown },
): PreloadedSectionsByProject | undefined => {
  if (!Array.isArray(project.section)) return undefined;
  return new Map([
    [
      project.id,
      project.section as Array<{ section_title: string; isDone?: boolean | null }>,
    ],
  ]);
};

const getBoardTasks = async (
  project_id: any,
  user_id: any,
  currentUserId?: number,
  options: { parallel?: boolean } = {}
) => {
  const projectId = parseInt(project_id?.toString());
  const userId = parseInt(user_id?.toString());
  try {
    if (!projectId || !userId) {
      return { status: 400, json: { message: "projectId and userId are required" } };
    }

    const project = await prisma.project.findFirst({
      where: { id: projectId, status: "Normal", ...getProjectWhere(userId) },
      select: {
        ...projectBootstrapSelect,
        sections: true,
        seeded: true,
        targetDate: true,
        ...getProjectIncludeWithoutTasks({
          userId,
          userDbId: userId,
          currentUserId,
        }),
        team: {
          select: {
            ...teamBillingSnapshotSelect,
            totalSeats: true,
            googleAccountId: true,
            stripe_customer_id: true,
            allowedEmailDomains: true,
            googleAccount: { select: { userId: true } },
            team_activity: { select: { hasCompletedTrial: true } },
          },
        },
        project_view: getProjectViewInclude({ currentUserId }),
      },
      relationLoadStrategy: "join",
    });
    if (!project) {
      return { status: 403, json: { message: "No access to this board" } };
    }

    const parallel = options.parallel !== false;
    const showsSubtasksRead: Promise<boolean | undefined> = parallel
      ? boardDefaultShowsSubtasks(currentUserId as UserId | undefined ?? userId as UserId)
      : Promise.resolve(undefined);
    void showsSubtasksRead.catch((error) => {
      console.warn("[getBoardTasks] Subtask visibility read failed:", error instanceof Error ? error.message : String(error));
    });
    const tasks = await prisma.task.findMany({
      where: { projectId, ...getTaskWhere() },
      omit: taskBoardOmit,
      include: {
        ...getBoardTaskInclude({ userId, userDbId: userId, currentUserId, includeCachedDescription: true }),
        customFieldValues: {
          select: { fieldId: true, value: true, numericValue: true },
        },
        taskReadStates: { where: { userId: currentUserId ?? userId }, select: { lastReadAt: true } },
      },
      relationLoadStrategy: "join",
    });
    const preloadedSections = preloadedSectionsFor(project);
    const enrichTasks = async () => {
      if (!parallel) {
        const tasksWithOpenBlockers = await attachOpenBlockingTasks(
          tasks as Array<(typeof tasks)[number] & TaskWithBlockingRelations>,
          preloadedSections,
        );
        const tasksWithWaitingOnUsers = await attachWaitingOnUsers(
          tasksWithOpenBlockers,
          currentUserId ?? userId,
        );
        const agentStatusRows = await attachAgentStatus(tasksWithWaitingOnUsers, Date.now(), {
          userId,
          projectId,
        });
        return withAgentStatus(tasksWithWaitingOnUsers, agentStatusRows);
      }
      const [tasksWithOpenBlockers, waitingRows, agentStatusRows] = await Promise.all([
        attachOpenBlockingTasks(
          tasks as Array<(typeof tasks)[number] & TaskWithBlockingRelations>,
          preloadedSections,
        ),
        attachWaitingOnUsers(tasks, currentUserId ?? userId),
        attachAgentStatus(tasks, Date.now(), { userId, projectId }),
      ]);
      const waitingById = new Map(waitingRows.map((row) => {
        const fields: Partial<WaitingAgentFields> = {};
        const extra = row as typeof row & Partial<WaitingAgentFields>;
        if (Object.hasOwn(row, "waitingOnUser")) fields.waitingOnUser = extra.waitingOnUser;
        if (Object.hasOwn(row, "waitingOnAgent")) fields.waitingOnAgent = extra.waitingOnAgent;
        if (Object.hasOwn(row, "waitingOnAgentId")) fields.waitingOnAgentId = extra.waitingOnAgentId;
        return [row.id, fields] as const;
      }));
      const tasksWithWaitingOnUsers = tasksWithOpenBlockers.map((task) => {
        const waiting = waitingById.get(task.id);
        return waiting ? { ...task, ...waiting } : task;
      });
      return withAgentStatus(tasksWithWaitingOnUsers, agentStatusRows);
    };
    const tasksWithAgentStatus = await enrichTasks();

    const scopedShowsSubtasks = (await showsSubtasksRead) ?? await boardDefaultShowsSubtasks(currentUserId as UserId | undefined ?? userId as UserId);
    const sanitizedProject = sanitizeProjectBoardFilters(project, currentUserId ?? userId, false, scopedShowsSubtasks);
    const { allViews = [], ...projectView } =
      sanitizedProject.project_view ?? {};
    const projectPayload = sanitizedProject.project_view
      ? { ...sanitizedProject, project_view: projectView }
      : sanitizedProject;

    return {
      status: 200,
      json: {
        project: projectPayload,
        tasks: tasksWithAgentStatus.map(stripForeignTaskRelations),
        allViews,
      },
    };
  } catch (error) {
    console.log("getBoardTasks error:", error);
    return { status: 400, json: { message: JSON.stringify(error) } };
  }
};

export default getBoardTasks;
