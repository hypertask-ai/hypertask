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
import { attachWaitingOnUsers } from "@/utils/controllers/tasks/attachWaitingOnUsers";
import {
  attachOpenBlockingTasks,
  type TaskWithBlockingRelations,
} from "@/utils/controllers/tasks/attachOpenBlockingTasks";

type AgentStatusRead = ReturnType<typeof attachAgentStatus>;

const withAgentStatus = <T extends { id: number }>(tasks: T[], rows: Awaited<AgentStatusRead>) => {
  const agentStatusById = new Map(
    rows.filter((row) => "agentStatus" in row).map((row) => [row.id, row.agentStatus]),
  );
  return tasks.map((task) =>
    agentStatusById.has(task.id) ? { ...task, agentStatus: agentStatusById.get(task.id) ?? null } : task,
  );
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
      ? boardDefaultShowsSubtasks(currentUserId ?? userId)
      : Promise.resolve(undefined);
    void showsSubtasksRead.catch(() => undefined);
    const tasks = await prisma.task.findMany({
      where: { projectId, ...getTaskWhere() },
      omit: taskBoardOmit,
      include: {
        ...getBoardTaskInclude({ userId, userDbId: userId, currentUserId, includeCachedDescription: true }),
        customFieldValues: {
          select: { fieldId: true, value: true, numericValue: true },
        },
      },
      relationLoadStrategy: "join",
    });
    const showsSubtasks = await showsSubtasksRead;
    const agentStatusRead: AgentStatusRead | undefined = parallel
      ? attachAgentStatus(tasks, Date.now(), { userId, projectId })
      : undefined;
    void agentStatusRead?.catch(() => undefined);

    const tasksWithOpenBlockers = await attachOpenBlockingTasks(
      tasks as Array<(typeof tasks)[number] & TaskWithBlockingRelations>,
    );
    const tasksWithWaitingOnUsers = await attachWaitingOnUsers(
      tasksWithOpenBlockers,
      currentUserId ?? userId,
    );

    const tasksWithAgentStatus = agentStatusRead
      ? withAgentStatus(tasksWithWaitingOnUsers, await agentStatusRead)
      : await attachAgentStatus(tasksWithWaitingOnUsers, Date.now(), {
        userId,
        projectId,
      });

    const scopedShowsSubtasks = showsSubtasks ?? await boardDefaultShowsSubtasks(currentUserId ?? userId);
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
