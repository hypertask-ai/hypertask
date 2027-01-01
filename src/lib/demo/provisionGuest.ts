import { Prisma } from "@prisma/client";
import { sanitizeBoardFilters } from "@/utils/helperFunctions/Views/BoardFilterSanitizer";
import { randomUUID } from "crypto";
import { endOfWeek, startOfWeek } from "date-fns";

import {
  defaultHour,
  defaultMinutes,
  PriorityConstants,
} from "@/lib/constants/constants";
import type { ProjectId, TeamId, UserId } from "@/lib/ids";
import prisma from "@/lib/prisma";
import { getSequentialLetters } from "@/utils/helperFunctions/helperFunctions";
import { createProjectViewAndCreateDefault } from "@/utils/controllers/projects/create";
import { createProvisionedProjectWithStableName } from "@/utils/controllers/projects/createProjectWithStableName";
import { getUniqueSlug } from "@/utils/controllers/projects/views/viewsHelperAPIfunctions";
import { createProvisionedTaskCore } from "@/utils/controllers/tasks/createTaskCore";
import { generateDemoBoard, type DemoBoard } from "./generateDemoBoard";
import {
  GUEST_SEED_TASKS,
  GUEST_SEED_TASKS_IN_PROGRESS,
  getGuestSeedTasksInProgress,
} from "./guestSeedTasks";
import { GUEST_UID_PREFIX } from "./guest";

const USER_RECORD_INCLUDE = {
  UserSetting: true,
  userPicture: true,
} satisfies Prisma.UserInclude;

export type GuestUserRecord = Prisma.UserGetPayload<{
  include: typeof USER_RECORD_INCLUDE;
}>;

export type ProvisionedGuest = {
  userId: UserId;
  projectId: ProjectId;
  uniqueIdentifier: string;
  boardUrl: string;
  userRecord: GuestUserRecord;
};

export type GuestBoardOwner = {
  userId: UserId;
  googleAccountId: string;
  teamId: TeamId;
};

export type ProvisionedGuestBoard = Omit<ProvisionedGuest, "userRecord">;

type GeneratedTaskRecord = {
  dueDate: Date | null;
  labelKey: string | null;
  priority: number | null;
};

type GeneratedLabel = {
  id: string;
  createdAt: Date;
  value: string | null;
  projectId: ProjectId | null;
};

type GuestBoardKind = "skeleton" | "generated" | "learn";

function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

function reserveSlugs(slugs: (string | null)[]): (string | null)[] {
  const reserved = new Set<string>();
  return slugs.map((base) => {
    if (base === null) return null;
    let slug = base;
    for (let suffix = 2; reserved.has(slug); suffix += 1) slug = `${base}-${suffix}`;
    reserved.add(slug);
    return slug;
  });
}

const sectionRanking = (index: number) => `A${String((index + 1) * 100).padStart(4, "0")}`;
const taskRanking = (index: number) => `A${String((index + 1) * 100).padStart(4, "0")}`;

function generatedViewSpecs(board: DemoBoard): DemoBoard["views"] {
  const seen = new Set<string>();
  return board.views.filter(({ title }) => {
    const key = title.trim().toLocaleLowerCase();
    if (!key || key === "board" || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function dueDateFromDays(dueInDays: number | null, now: Date): Date | null {
  if (dueInDays === null) return null;
  const dueDate = new Date(now);
  dueDate.setDate(dueDate.getDate() + dueInDays);
  dueDate.setHours(defaultHour, defaultMinutes, 0, 0);
  return dueDate;
}

function priorityIndex(filterValue: string): number | null {
  const numericValue = Number(filterValue);
  if (Number.isInteger(numericValue) && numericValue >= 1 && numericValue <= 4) {
    return numericValue;
  }

  const normalized = filterValue.trim().toLocaleLowerCase();
  return (
    PriorityConstants.find(
      (priority) => priority.Priority_Value.toLocaleLowerCase() === normalized,
    )?.priority_index ?? null
  );
}

function buildGeneratedViewFilter({
  filterType,
  filterValue,
  labels,
  tasks,
}: DemoBoard["views"][number] & {
  labels: Map<string, GeneratedLabel>;
  tasks: GeneratedTaskRecord[];
}) {
  const normalizedValue = filterValue.trim().toLocaleLowerCase();

  if (filterType === "label") {
    const label = labels.get(normalizedValue);
    if (!label) return null;
    return {
      matchCount: tasks.filter((task) => task.labelKey === normalizedValue).length,
      filters: {
        matchFilters: "ANY",
        addedFilters: [{ type: "Labels", searchPayload: [label] }],
      },
    } as const;
  }

  if (filterType === "priority") {
    const index = priorityIndex(normalizedValue);
    const priority = PriorityConstants.find(
      (candidate) => candidate.priority_index === index,
    );
    if (!priority) return null;
    return {
      matchCount: tasks.filter((task) => task.priority === index).length,
      filters: {
        matchFilters: "ANY",
        addedFilters: [
          {
            type: "Priority",
            searchPayload: [{ id: priority.priority_index, ...priority }],
          },
        ],
      },
    } as const;
  }

  if (filterType === "due" && normalizedValue === "this-week") {
    const now = new Date();
    const weekStart = startOfWeek(now, { weekStartsOn: 1 });
    const weekEnd = endOfWeek(now, { weekStartsOn: 1 });
    return {
      matchCount: tasks.filter(
        (task) =>
          task.dueDate !== null &&
          task.dueDate >= weekStart &&
          task.dueDate <= weekEnd,
      ).length,
      filters: {
        matchFilters: "ANY",
        addedFilters: [
          {
            type: "DueDate",
            searchPayload: [
              {
                id: 1,
                fromDate: null,
                toDate: null,
                selectedDate: null,
                condition: null,
                dynamicRange: "THIS_WEEK",
              },
            ],
          },
        ],
      },
    } as const;
  }

  return null;
}

async function createGeneratedViews({
  board,
  labels,
  projectId,
  tasks,
  userId,
}: {
  board: DemoBoard;
  labels: Map<string, GeneratedLabel>;
  projectId: ProjectId;
  tasks: GeneratedTaskRecord[];
  userId: UserId;
}) {
  const projectView = await prisma.project_View.findUniqueOrThrow({
    relationLoadStrategy: "join",
    where: { projectId },
    include: {
      default_view: true,
      project: { include: { section: { where: { deleted: false } } } },
    },
  });
  if (!projectView.default_view) {
    throw new Error("Guest board default view was not created");
  }

  const eligibleViews: { title: string; filters: unknown }[] = [];
  const usedTaskCounts = new Set<number>();
  for (const spec of generatedViewSpecs(board)) {
    if (eligibleViews.length >= 3) break;
    const generatedFilter = buildGeneratedViewFilter({ ...spec, labels, tasks });
    if (
      !generatedFilter ||
      generatedFilter.matchCount < 1 ||
      generatedFilter.matchCount >= tasks.length ||
      usedTaskCounts.has(generatedFilter.matchCount)
    ) {
      continue;
    }

    eligibleViews.push({ title: spec.title.trim(), filters: generatedFilter.filters });
    usedTaskCounts.add(generatedFilter.matchCount);
  }

  const slugResults = await Promise.allSettled(
    eligibleViews.map(async ({ title }) => getUniqueSlug(projectView.id, title)),
  );
  const slugs = reserveSlugs(slugResults.map(settledValue));
  const viewResults = await Promise.allSettled(eligibleViews.map(async ({ title, filters }, index) => {
    const view = await prisma.view.create({
      data: {
        title,
        slug: slugs[index],
        project_view_id: projectView.id,
        userId,
        board_sorting_mode: "Manual",
        board_filters: sanitizeBoardFilters(
          filters
        ) as unknown as Prisma.InputJsonValue,
        board_columns_view: projectView.project.section as unknown as Prisma.InputJsonValue,
        visibility: "Public",
        lastUsedAt: new Date(),
      },
      select: { id: true },
    });
    await prisma.view_Last_Used.create({
      data: { userId, viewId: view.id, lastUsedAt: new Date() },
      select: { id: true },
    });
    return view.id;
  }));

  const viewOrder = [projectView.default_view.id, ...viewResults.map(settledValue)];
  await prisma.$transaction([
    prisma.project_View.update({
      where: { id: projectView.id },
      data: { default_view_order: viewOrder },
      select: { id: true },
    }),
    prisma.user_Project_View.upsert({
      where: {
        user_project: { userId, project_view_id: projectView.id },
      },
      create: {
        userId,
        project_view_id: projectView.id,
        view_order: viewOrder,
      },
      update: { view_order: viewOrder },
      select: { id: true },
    }),
  ]);
}

async function provisionGeneratedBoard(
  board: DemoBoard,
  owner: GuestBoardOwner,
  {
    seedGuestInbox = false,
    boardKind = "generated",
  }: { seedGuestInbox?: boolean; boardKind?: GuestBoardKind } = {},
): Promise<ProvisionedGuestBoard> {
  const uniqueIdentifier = getSequentialLetters(`${board.name} demo`);
  const project = await createProvisionedProjectWithStableName({
    ownerId: owner.userId,
    title: board.name,
    teamId: owner.teamId,
    googleAccountId: owner.googleAccountId,
    uniqueIdentifier,
    seeded: true,
  });
  const createMember = async () => prisma.member.create({
    data: {
      userId: owner.userId,
      projectId: project.id,
      agentId: null,
      role: "Admin",
      status: "Accepted",
      acceptedAt: new Date(),
    },
    select: { id: true },
  });

  const labelValues = new Map<string, string>();
  for (const { label } of board.columns.flatMap(({ tasks }) => tasks)) {
    const value = label?.trim();
    const key = value?.toLocaleLowerCase();
    if (value && key && !labelValues.has(key)) labelValues.set(key, value);
  }
  const createSectionsInOrder = async () => {
    const data = board.columns.map((column, columnIndex) => ({
      projectId: project.id,
      section_title: column.title,
      ranking: sectionRanking(columnIndex),
    }));
    const select = { id: true, section_title: true, ranking: true } as const;
    if (data.length > 1 && Reflect.has(prisma.section, "createManyAndReturn")) {
      const sections = await prisma.section.createManyAndReturn({ data, select });
      return sections.sort((a, b) => a.ranking.localeCompare(b.ranking));
    }
    const created = [];
    for (const section of data) {
      created.push(await prisma.section.create({ data: section, select }));
    }
    return created;
  };
  const [[memberResult, sectionsResult], labelResults] = await Promise.all([
    Promise.allSettled([createMember(), createSectionsInOrder()]),
    Promise.allSettled([...labelValues].map(async ([key, value]) => {
      const label = await prisma.label.create({ data: { projectId: project.id, value } });
      return [key, label as GeneratedLabel] as const;
    })),
  ]);
  settledValue(memberResult);
  const sections = settledValue(sectionsResult);
  const labels = new Map<string, GeneratedLabel>(labelResults.map(settledValue));
  const tasks: GeneratedTaskRecord[] = [];
  const createdTaskIds: number[] = [];
  const dueDateBase = new Date();
  const seedTasks = boardKind === "skeleton"
    ? getGuestSeedTasksInProgress(
        true,
      )
    : [];
  let taskCount = 0;
  for (const [columnIndex, column] of board.columns.entries()) {
    const section = sections[columnIndex];

    for (const [taskIndex, task] of column.tasks.entries()) {
      const dueDate =
        boardKind === "skeleton" && taskCount === 0
          ? dueDateFromDays(-1, dueDateBase)
          : dueDateFromDays(task.dueInDays, dueDateBase);
      const created = await createProvisionedTaskCore({
        creationChannel: "api",
        title: task.title,
        description:
          seedTasks.find((seed) => seed.title === task.title)?.description ??
          (task as { description?: string }).description ?? "",
        userId: owner.userId,
        projectId: project.id,
        sectionId: section.id,
        sectionTitle: section.section_title,
        projectIdentifier: uniqueIdentifier,
        ranking: taskRanking(taskIndex),
        priorityIndex: task.priority ?? 0,
        dueDate: dueDate ?? undefined,
        updateTeamActivity: false,
      });
      taskCount += 1;
      createdTaskIds.push(created.task.id);

      const assignOwner =
        boardKind === "skeleton" ||
        (boardKind === "generated" && taskIndex % 2 === 0);
      const linkAssignee = async () => {
        if (!assignOwner) return;
        await prisma.assignees.create({
          data: {
            assignerId: owner.userId,
            taskId: created.task.id,
            userId: owner.userId,
          },
          select: { id: true },
        });
      };

      const labelKey = task.label?.trim().toLocaleLowerCase() ?? null;
      const linkLabel = async () => {
        const label = labelKey ? labels.get(labelKey) : undefined;
        if (!label) return;
        await prisma.taskLabel.create({
          data: { taskId: created.task.id, labelId: label.id },
          select: { id: true },
        });
      };
      const [assigneeResult, taskLabelResult] = await Promise.allSettled([
        linkAssignee(),
        linkLabel(),
      ]);
      settledValue(assigneeResult);
      settledValue(taskLabelResult);

      tasks.push({
        dueDate,
        labelKey,
        priority: task.priority,
      });
    }
  }

  const seedInbox = async () => {
    if (!seedGuestInbox) return;
    await prisma.$transaction(async (tx) => {
      const agent = await tx.agent.create({
        data: {
          displayName: "Hyper AI",
          userId: owner.userId,
          boardHomeTeamId: owner.teamId,
        },
        select: { id: true },
      });
      await tx.notification.createMany({
        data: createdTaskIds.map((taskId) => ({
          userId: owner.userId,
          fromUserId: owner.userId,
          fromAgentId: agent.id,
          taskId,
          projectId: project.id,
          type: "Assigned",
          seen: false,
        })),
      });
    });
  };
  const updateTeamActivity = async () => prisma.team_Activity.update({
    where: { teamId: owner.teamId },
    data: { total_tasks: { increment: taskCount }, lastActiviyAt: new Date() },
  });
  const createViews = async () => {
    await createProjectViewAndCreateDefault({ projectId: project.id, userId: owner.userId });
    await createGeneratedViews({
      board,
      labels,
      projectId: project.id as ProjectId,
      tasks,
      userId: owner.userId,
    });
  };
  const [inboxResult, activityResult, viewsResult] = await Promise.allSettled([
    seedInbox(),
    updateTeamActivity(),
    createViews(),
  ]);
  settledValue(inboxResult);
  settledValue(activityResult);
  settledValue(viewsResult);

  return {
    userId: owner.userId,
    projectId: project.id as ProjectId,
    uniqueIdentifier,
    boardUrl: `/project?id=${project.id}`,
  };
}

const EMPTY_BOARD: DemoBoard = {
  name: "My Board",
  views: [],
  columns: [
    {
      title: "To Do",
      tasks: GUEST_SEED_TASKS.map(({ title, description }) => ({
        title,
        description,
        label: null,
        priority: null,
        dueInDays: null,
      })) as unknown as DemoBoard["columns"][number]["tasks"],
    },
    {
      title: "In Progress",
      tasks: GUEST_SEED_TASKS_IN_PROGRESS.map(({ title, description }) => ({
        title,
        description,
        label: null,
        priority: null,
        dueInDays: null,
      })) as unknown as DemoBoard["columns"][number]["tasks"],
    },
    { title: "Done", tasks: [] },
  ],
};

const LEARN_BOARD: DemoBoard = {
  name: "Learn Hypertask",
  views: [],
  columns: [
    {
      title: "To Do",
      tasks: [
        {
          title: "Explore your first board",
          label: null,
          priority: null,
          dueInDays: null,
        },
        {
          title: "Move between tasks with J and K",
          label: null,
          priority: null,
          dueInDays: null,
        },
        {
          title: "Open a task with Enter",
          label: null,
          priority: null,
          dueInDays: null,
        },
      ],
    },
    {
      title: "In Progress",
      tasks: [
        {
          title: "Try the command center",
          label: null,
          priority: null,
          dueInDays: null,
        },
        {
          title: "Create your next task",
          label: null,
          priority: null,
          dueInDays: null,
        },
      ],
    },
    {
      title: "Done",
      tasks: [
        {
          title: "Start the Hypertask tutorial",
          label: null,
          priority: null,
          dueInDays: null,
        },
      ],
    },
  ],
};

const boardFor = (purpose: string, teamId?: TeamId) =>
  purpose ? generateDemoBoard(purpose, teamId) : Promise.resolve(EMPTY_BOARD);

export async function provisionGuestBoard(
  purpose: string,
  owner: GuestBoardOwner,
): Promise<ProvisionedGuestBoard> {
  return provisionGeneratedBoard(await boardFor(purpose, owner.teamId as TeamId), owner, {
    boardKind: purpose ? "generated" : "skeleton",
  });
}

export async function provisionLearnBoard(
  owner: GuestBoardOwner,
): Promise<ProvisionedGuestBoard> {
  return provisionGeneratedBoard(LEARN_BOARD, owner, { boardKind: "learn" });
}

export async function provisionGuest(purpose: string): Promise<ProvisionedGuest> {
  const board = await boardFor(purpose);
  const guestUuid = randomUUID();
  const uid = `${GUEST_UID_PREFIX}${guestUuid}`;
  const email = `guest+${guestUuid}@demo.hypertask.ai`;

  const owner = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        uid,
        email,
        displayName: "Guest",
        stripe_customer_id: null,
      },
    });
    const createSetting = async () => tx.userSetting.create({
      data: {
        userId: user.id,
        onboardingTourStatus: true,
        onboardingTutorialStatus: true,
        isVerified: true,
        notification: true,
        ...(board === EMPTY_BOARD
          ? { notificationMatrix: { showImportantSplit: true } }
          : {}),
      },
    });
    const [settingResult, pictureResult, userActivityResult] = await Promise.allSettled([
      createSetting(),
      (async () => tx.userPicture.create({
        data: { userId: user.id, displayName: "Guest", basePhotoURL: null },
      }))(),
      (async () => tx.user_Activity.create({
        data: { userId: user.id, totalTeamsOwned: 1, lastActiveAt: new Date() },
      }))(),
    ]);
    const userSetting = settledValue(settingResult);
    settledValue(pictureResult);
    settledValue(userActivityResult);
    const googleAccount = await tx.googleAccount.create({
      data: { userId: user.id, stripe_customer_id: "" },
    });
    const team = await tx.team.create({
      data: {
        title: "Guest workspace",
        googleAccountId: googleAccount.id,
        stripe_customer_id: null,
        totalSeats: 1,
      },
    });
    await Promise.all([
      tx.team_Activity.create({
        data: { teamId: team.id, lastActiviyAt: new Date() },
      }),
      tx.member_Team.create({
        data: {
          userId: user.id,
          teamId: team.id,
          googleAccountId: googleAccount.id,
          status: "Accepted",
          acceptedAt: new Date(),
        },
      }),
      tx.user.update({
        where: { id: user.id },
        data: { UserSettingId: userSetting.id, accountId: googleAccount.id },
      }),
    ]);

    return {
      userId: user.id as UserId,
      googleAccountId: googleAccount.id,
      teamId: team.id as TeamId,
    };
  });

  const provisionedBoard = await provisionGeneratedBoard(board, owner, {
    seedGuestInbox: board === EMPTY_BOARD,
    boardKind: purpose ? "generated" : "skeleton",
  });
  const userRecord = await prisma.user.findUniqueOrThrow({
    relationLoadStrategy: "join",
    where: { id: owner.userId },
    include: USER_RECORD_INCLUDE,
  });

  return { ...provisionedBoard, userRecord };
}
