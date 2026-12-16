import { userIdSchema } from "@/lib/identity";
import { enqueueBoardCreated, processAnalyticsIntentSoon } from "@/lib/telemetry/savedWork";
import { CreateLogInput, IUser } from "@/models/model";
import { getSequentialLetters } from "@/utils/helperFunctions/helperFunctions";
import { LogType, Status, type User } from "@prisma/client";
import createLog from "@/utils/controllers/logs/createLog";
import prisma from "@/lib/prisma";
import { stripe } from "@/lib/subscription";
import { createProjectViewAndCreateDefault } from "../projects/create";
import { generalConfig } from "@/lib/configs/general.config";
import { createProvisionedProjectWithStableName } from "../projects/createProjectWithStableName";
import { createProvisionedTaskCore } from "../tasks/createTaskCore";
import assigneesAssign from "../assignees/assign";
import { stripeCustomerName } from "@/lib/stripeCustomerName";
import { logPersonal, recordId } from "@/utils/controllers/logs/quietPersonalLog";
import { isPlanLimitsEnabled, isPlanLimitReachedError } from "@/lib/planLimits";
import { createBoardFromManifest } from "@/lib/mcp/boards/createBoardFromManifest";
import { isFeatureEnabled } from "@/lib/flags";
import { HTPR_10418_STARTER_CARDS_FLAG } from "@/lib/flags/definitions/htpr-10418-starter-cards";

export type OnboardingUser = Pick<User, "id"> &
  Partial<Pick<User, "email" | "displayName" | "stripe_customer_id">>;

type CompleteOnboardingFirstStepOptions = {
  createInitialBoard?: boolean;
};

const completeOnboardingFirstStep = async (
  exist_user: OnboardingUser,
  teamTitle: string,
  boardTitle: string,
  companySize: string,
  companyRole: string,
  options: CompleteOnboardingFirstStepOptions,
  createSampleBoard: typeof createOnboardingSampleBoardProject,
) => {
  try {
    console.log(
      "-------- finding the google account we created during signup ----------"
    );
    let googleAccount = await prisma.googleAccount.findFirst({
      where: {
        userId: exist_user.id,
      },
    });
    console.log("🚀 Found googleAccount:", googleAccount);
    if (!googleAccount) {
      googleAccount = await prisma.googleAccount.create({
        data: {
          userId: exist_user.id,
          stripe_customer_id: exist_user.stripe_customer_id || "",
        },
      });
      console.log("🚀 Created new googleAccount:", googleAccount);
    }
    const customer = await createCustomerIfNull(
      googleAccount.stripe_customer_id,
      stripeCustomerName(exist_user?.email),
      googleAccount.id
    );

    await logPersonal(exist_user.id, "onboarding stripe customer", { customerId: recordId(customer?.id), outcome: "ready", }, customer);
    console.log("++++++++++++++++++++++++");

    console.log("-------- Creating a team ----------");

    const Team = await prisma.team.create({
      data: {
        title: teamTitle,
        googleAccountId: googleAccount.id,
        stripe_customer_id: customer.id,
        totalSeats: 1,
        survey: {
          companySize,
          companyRole,
        },
      },
    });
    let Project = null;
    console.log(" Team Created ========> ", Team);
    await prisma.team_Activity.create({
      data: {
        lastActiviyAt: new Date(),
        teamId: Team.id,
      },
    });
    await prisma.user_Activity.update({
      where: { userId: exist_user.id },
      data: { totalTeamsOwned: { increment: 1 } },
    });
    const TeamCreateLog: CreateLogInput = {
      log: `${exist_user.displayName} created a New Team "${Team.title}"`,
      type: LogType.Team,
      status: Status.Normal,
      LoggedById: exist_user.id,
    };
    createLog(TeamCreateLog);
    if (options.createInitialBoard !== false) {
      Project = await createSampleBoard({
        exist_user,
        boardTitle,
        Team,
        googleAccount,
      });
    } else {
      console.log("============== skipping initial board creation ============");
    }

    return { Project, Team };
  } catch (error) {
    if (isPlanLimitReachedError(error)) throw error;
    console.error("🚀 ~ CompleteOnboardingFirstStep ~ error:", error);
    throw error;
  }
};

export const CompleteOnboardingFirstStep = (
  exist_user: OnboardingUser,
  teamTitle: string,
  boardTitle: string,
  companySize: string,
  companyRole: string,
  options: CompleteOnboardingFirstStepOptions = {},
) => completeOnboardingFirstStep(exist_user, teamTitle, boardTitle, companySize, companyRole, options, createOnboardingSampleBoardProject);

export const CompleteOnboardingFirstStepProvisioning = (
  exist_user: OnboardingUser,
  teamTitle: string,
  boardTitle: string,
  companySize: string,
  companyRole: string,
  options: CompleteOnboardingFirstStepOptions = {},
) => completeOnboardingFirstStep(exist_user, teamTitle, boardTitle, companySize, companyRole, options, createProvisionedOnboardingSampleBoardProject);

const SEED_STARTER_TASKS: boolean = false;

const CONNECT_YOUR_AI_TASK_TITLE = "Connect your AI to Hypertask";

const CONNECT_YOUR_AI_CLI_STEP_BROWSER = "<p><strong>Terminal / CLI:</strong> install with <code>curl -fsSL https://hypertask.ai/install | sh</code>. Windows PowerShell: <code>irm https://hypertask.ai/install.ps1 | iex</code>. Then run <code>hypertask login</code>: it opens your browser to authorize this Hypertask account.</p>";

const TWO_CARD_STARTER_TASKS = [
  {
    title: "Try assigning this task to your agent",
    description:
      "<p>Connect Claude Code, Cursor, Codex, or ChatGPT in the right sidebar and watch your agent pick up this card live.</p>",
  },
  {
    title: "Press C to add a real task",
    description:
      "<p>Press <strong>C</strong> anywhere on the board to add your first real task, or press <strong>Ctrl/Cmd + K</strong> for any board action.</p>",
  },
];

const CONNECT_YOUR_AI_TASK = () => ({
  title: CONNECT_YOUR_AI_TASK_TITLE,
  description: [
    "<p>Use Claude, ChatGPT, Claude Code, Codex, Cursor or VS Code to read, create and update tasks on this board.</p>",
    "<p><strong>Claude or ChatGPT:</strong> add <code>https://mcp.hypertask.ai/mcp</code> as an MCP server, then use the Hypertask <strong>Approve and connect</strong> page. You do not need to generate a token for this sign-in flow.</p>",
    "<p><strong>Claude Code:</strong> <code>claude mcp add --transport http hypertask https://mcp.hypertask.ai/mcp</code> and approve the connection when prompted.</p>",
    "<p><strong>Codex, Cursor or VS Code:</strong> add the same remote HTTP MCP server in your client's MCP settings and approve if supported. For clients that require a config file/token instead, open the board's existing Connect/MCP instructions and use its client-specific configuration. Never post the token in a task or chat.</p>",
    CONNECT_YOUR_AI_CLI_STEP_BROWSER,
  ].join(""),
});

const STARTER_BOARD_SECTIONS: {
  section_title: string;
  ranking: string;
  tasks: { title: string; description: string }[];
}[] = [
  {
    section_title: "To Do",
    ranking: "A0100",
    tasks: [
      {
        title: "Add your first task — press C",
        description:
          "<p>Press <strong>C</strong> anywhere on the board to create a task. Type a title, hit Enter. That's the whole loop, and it's the fastest one you'll find.</p>",
      },
      {
        title: "Run anything from the command bar — Ctrl/Cmd + K",
        description:
          "<p>One shortcut reaches every action, board, and task in Hypertask. When you forget a key, <strong>Ctrl/Cmd + K</strong> is the one to remember.</p>",
      },
      {
        title: "Let the AI plan your work — press 5",
        description:
          "<p>Press <strong>5</strong> to open the AI chat and tell it what you're working on. It drafts tasks, breaks down big ones, and reshapes your board on request.</p>",
      },
      {
        title: "Assign a teammate — press A",
        description:
          "<p>Select a task and press <strong>A</strong> to hand it off. Invite people from Settings first if it's just you so far.</p>",
      },
    ],
  },
  {
    section_title: "In Progress",
    ranking: "A0200",
    tasks: [
      {
        title: "Move me to Done — Shift + L",
        description:
          "<p>Select this task and press <strong>Shift + L</strong> to push it one column right (<strong>Shift + H</strong> moves left). Dragging works too, but the keys are quicker.</p>",
      },
    ],
  },
  {
    section_title: "Done",
    ranking: "A0300",
    tasks: [
      {
        title: "First task complete 🎉",
        description:
          "<p>Parked here so you can see the Done column. Clear out these starter tasks whenever you're ready — press <strong>#</strong> to delete a selected one.</p>",
      },
    ],
  },
];

export const createOnboardingSampleBoardProject = async (
  params: Parameters<typeof createProvisionedOnboardingSampleBoardProject>[0],
) => {
  const { exist_user, boardTitle, Team, googleAccount } = params;
  if (!(await isPlanLimitsEnabled(exist_user.id))) {
    return createProvisionedOnboardingSampleBoardProject(params);
  }
  const twoCardStarterEnabled = await isFeatureEnabled(HTPR_10418_STARTER_CARDS_FLAG, exist_user.id);
  const connectAiTask = CONNECT_YOUR_AI_TASK();
  const starterTasks = SEED_STARTER_TASKS
    ? STARTER_BOARD_SECTIONS.flatMap((section, sectionIndex) => section.tasks.map((task) => ({ ...task, sectionIndex, labelNames: [], priority: 0, estimate: 0 })))
    : [];
  const onboardingTasks = twoCardStarterEnabled
    ? TWO_CARD_STARTER_TASKS.map((task) => ({ ...task, sectionIndex: 0, labelNames: [], priority: 0, estimate: 0 }))
    : [{ ...connectAiTask, sectionIndex: 0, labelNames: [], priority: 0, estimate: 0 }];
  const firstTaskPointerIndex = twoCardStarterEnabled ? 0 : starterTasks.length;
  const result = await createBoardFromManifest({
    teamId: Team.id,
    googleAccountId: googleAccount.id,
    manifest: {
      title: boardTitle,
      sections: STARTER_BOARD_SECTIONS.map((section) => ({ title: section.section_title })),
      labels: [],
      tasks: [...starterTasks, ...onboardingTasks],
    },
    userId: exist_user.id,
    userEmail: exist_user.email ?? "",
    userDisplayName: exist_user.displayName,
    creation: {
      method: "seeded",
      channel: "api",
      firstTaskPointerIndex,
    },
  });
  const pointer = result.tasks[firstTaskPointerIndex];
  const project = await prisma.project.findUniqueOrThrow({ where: { id: result.board.id } });
  try {
    const hyperAi = await prisma.user.findUnique({ where: { id: generalConfig.hyperAiId } });
    if (hyperAi) await assigneesAssign(hyperAi as unknown as IUser, userIdSchema.parse(exist_user.id), pointer.id, undefined, undefined, { intent: "assign" });
  } catch (error) {
    console.error("Error assigning onboarding task:", error);
  }
  return project;
};

export const createProvisionedOnboardingSampleBoardProject = async ({
  exist_user,
  boardTitle,
  Team,
  googleAccount,
}: {
  exist_user: OnboardingUser;
  boardTitle: string;
  Team: { id: string; title: string | null };
  googleAccount: { id: string };
}) => {
  const uniqueIdentifier = getSequentialLetters(boardTitle);
  const twoCardStarterEnabled = await isFeatureEnabled(HTPR_10418_STARTER_CARDS_FLAG, exist_user.id);

  const Project = await createProvisionedProjectWithStableName({
    ownerId: exist_user.id,
    title: boardTitle,
    teamId: Team.id,
    googleAccountId: googleAccount.id,
    uniqueIdentifier,
    sections: STARTER_BOARD_SECTIONS.map((s) => s.section_title),
    seeded: true,
  });

  const projectIdentifier = (
    Project.uniqueIdentifier ?? uniqueIdentifier
  ).toUpperCase();

  let firstSection: { id: number; section_title: string } | undefined;
  for (const sectionDef of STARTER_BOARD_SECTIONS) {
    let section;
    try {
      section = await prisma.section.create({
        data: {
          section_title: sectionDef.section_title,
          ranking: sectionDef.ranking,
          project: { connect: { id: Project.id } },
        },
      });
    } catch (error) {
      console.error(
        `Error creating onboarding starter section "${sectionDef.section_title}" (skipping):`,
        error
      );
      continue;
    }
    firstSection ??= section;

    for (const task of SEED_STARTER_TASKS ? sectionDef.tasks : []) {
      try {
        await createProvisionedTaskCore({
          creationChannel: "api",
          title: task.title,
          description: task.description,
          userId: generalConfig.hyperAiId,
          projectId: Project.id,
          sectionId: section.id,
          sectionTitle: section.section_title,
          projectIdentifier,
          createDrafts: false,
          updateTeamActivity: false,
        });
      } catch (error) {
        console.error(
          `Error creating onboarding starter task "${task.title}" (skipping):`,
          error
        );
      }
    }
  }

  try {
    processAnalyticsIntentSoon(await enqueueBoardCreated(prisma, Project.id, "seeded", { userId: exist_user.id }));
  } catch {
    console.error("[saved-work-analytics] intent enqueue failed");
  }

  if (firstSection) {
    const starterCards = twoCardStarterEnabled ? TWO_CARD_STARTER_TASKS : [CONNECT_YOUR_AI_TASK()];
    let pointerTaskId: number | undefined;
    try {
      for (const card of starterCards) {
        const { task } = await createProvisionedTaskCore({
          creationChannel: "api",
          title: card.title,
          description: card.description,
          userId: generalConfig.hyperAiId,
          projectId: Project.id,
          sectionId: firstSection.id,
          sectionTitle: firstSection.section_title,
          projectIdentifier,
          createDrafts: false,
          updateTeamActivity: false,
        });
        pointerTaskId ??= task.id;
      }
    } catch (error) {
      console.error(
        `Error creating onboarding task "${starterCards[0].title}" (skipping):`,
        error
      );
    }
    if (pointerTaskId !== undefined) {
      try {
        await prisma.project.update({
          where: { id: Project.id },
          data: { firstTaskPointerTaskId: pointerTaskId, firstTaskPointerSectionId: firstSection.id },
        });
        const hyperAi = await prisma.user.findUnique({
          where: { id: generalConfig.hyperAiId },
        });
        if (hyperAi) {
          await assigneesAssign(
            hyperAi as unknown as IUser,
            userIdSchema.parse(exist_user.id),
            pointerTaskId,
            undefined,
            undefined,
            { intent: "assign" }
          );
        }
      } catch (error) {
        console.error(
          `Error assigning onboarding task "${starterCards[0].title}" (skipping):`,
          error
        );
      }
    }
  }

  createProjectViewAndCreateDefault({
    projectId: Project.id,
    userId: exist_user.id,
  });

  const logBody: CreateLogInput = {
    log: `${exist_user.displayName} created a board "${boardTitle}" in team "${Team?.title}"`,
    type: LogType.Team,
    status: Status.Normal,
    LoggedById: exist_user.id,
  };
  createLog(logBody);

  return Project;
};

const createCustomerIfNull = async (
  customerId: string,
  customerName: string | undefined,
  googleAccountId: string
) => {
  try {
    const customer = await stripe.customers.retrieve(customerId);
    if (!customer) throw "User might not exist";
    else return customer;
  } catch (error) {
    const customer = await stripe.customers.create({
      name: customerName,
      metadata: { googleAccountId },
    });
    await prisma.googleAccount.update({
      where: {
        id: googleAccountId,
      },
      data: {
        stripe_customer_id: customer.id,
      },
    });
    return customer;
  }
};