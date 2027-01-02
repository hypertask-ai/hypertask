const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const flush = () => new Promise((resolve) => setImmediate(resolve));

function stepOne({ user, ownedTeam }) {
  const started = [];
  const teamQueries = [];
  const provisioned = [];
  const workspace = { Project: null, Team: { id: "team-new" } };
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { POST } = loadModule("src/app/api/users/completeOnboardingStep1/route.ts", {
    "@/lib/prisma": {
      default: {
        user: {
          findUnique: async () => {
            started.push("user");
            await gate;
            return user;
          },
        },
        team: {
          findFirst: async (query) => {
            started.push("team");
            teamQueries.push(query);
            await gate;
            return ownedTeam;
          },
        },
      },
    },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) },
    "@/utils/controllers/users/provisionFirstWorkspace": {
      provisionFirstWorkspace: async (...args) => {
        provisioned.push(args);
        return workspace;
      },
    },
  });
  const post = () => POST(
    new NextRequest("https://example.invalid/api/users/completeOnboardingStep1", {
      method: "POST",
      body: JSON.stringify({ teamTitle: "Team", companySize: "Just me", companyRole: "Freelancer" }),
    }),
  );
  return { post, release, started, teamQueries, provisioned, workspace };
}

test("step one starts the user and owned team reads before either finishes", async () => {
  const h = stepOne({ user: { id: 7 }, ownedTeam: null });
  const pending = h.post();
  await flush();
  const startedBeforeRelease = [...h.started].sort();
  h.release();
  const response = await pending;

  assert.deepEqual(startedBeforeRelease, ["team", "user"]);
  assert.deepEqual(h.teamQueries, [
    { where: { googleAccount: { userId: 7 } }, orderBy: { createdAt: "asc" } },
  ]);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { response: h.workspace });
  assert.equal(h.provisioned.length, 1);
});

test("step one returns 404 for a missing user even when an owned team is found", async () => {
  const h = stepOne({ user: null, ownedTeam: { id: "team-1" } });
  h.release();
  const response = await h.post();

  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { message: "User doesn't exist" });
  assert.equal(h.provisioned.length, 0);
});

test("step one returns the owned team without provisioning another", async () => {
  const h = stepOne({ user: { id: 7 }, ownedTeam: { id: "team-1" } });
  h.release();
  const response = await h.post();

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { response: { Project: null, Team: { id: "team-1" } } });
  assert.equal(h.provisioned.length, 0);
});

function pick(row, select) {
  return select ? Object.fromEntries(Object.keys(select).map((key) => [key, row[key]])) : row;
}

test("starter board writes read back only the fields they use", async (context) => {
  context.mock.method(console, "log", () => {});
  context.mock.method(console, "error", () => {});
  const sectionWrites = [];
  const projectWrites = [];
  const tasks = [];
  const assigned = [];
  const { createProvisionedOnboardingSampleBoardProject } = loadModule(
    "src/utils/controllers/users/completeOnboardingStep.ts",
    {
      "@/lib/identity": { userIdSchema: { parse: (value) => value } },
      "@/lib/telemetry/savedWork": {
        enqueueBoardCreated: async () => "intent-1",
        processAnalyticsIntentSoon: () => {},
      },
      "@/utils/helperFunctions/helperFunctions": { getSequentialLetters: () => "BRD" },
      "@/lib/configs/general.config": { generalConfig: { hyperAiId: 99 } },
      "@/lib/mcp/boards/createBoardFromManifest": { createBoardFromManifest: async () => null },
      "../projects/create": { createProjectViewAndCreateDefault: () => {} },
      "../projects/createProjectWithStableName": {
        createProvisionedProjectWithStableName: async () => ({ id: 44, uniqueIdentifier: "BRD" }),
      },
      "../tasks/createTaskCore": {
        createProvisionedTaskCore: async (input) => {
          tasks.push(input);
          return { task: { id: 77 } };
        },
      },
      "../assignees/assign": {
        default: async (actor, assigneeId, taskId) => { assigned.push({ actorId: actor.id, assigneeId, taskId }); },
      },
      "@/utils/controllers/logs/createLog": { default: () => {} },
      "@/lib/planLimits": { isPlanLimitsEnabled: async () => false, isPlanLimitReachedError: () => false },
      "@/lib/stripeCustomerName": { stripeCustomerName: () => "New" },
      "@/lib/subscription": { stripe: {} },
      "@/lib/prisma": {
        default: {
          section: {
            create: async (query) => {
              sectionWrites.push(query);
              return pick({ id: 9 + sectionWrites.length, ...query.data }, query.select);
            },
          },
          project: {
            update: async (query) => {
              projectWrites.push(query);
              return pick({ id: query.where.id, ...query.data }, query.select);
            },
          },
          user: { findUnique: async ({ where }) => ({ id: where.id }) },
        },
      },
    },
  );

  const project = await createProvisionedOnboardingSampleBoardProject({
    exist_user: { id: 7, email: "a@b.test", displayName: "A" },
    boardTitle: "Board",
    Team: { id: "team-1", title: "Team" },
    googleAccount: { id: "account-1" },
  });

  assert.deepEqual(project, { id: 44, uniqueIdentifier: "BRD" });
  assert.deepEqual(sectionWrites.map(({ data }) => data.section_title), ["To Do", "In Progress", "Done"]);
  for (const { select } of sectionWrites) assert.deepEqual(select, { id: true, section_title: true });
  assert.deepEqual(projectWrites, [
    {
      where: { id: 44 },
      data: { firstTaskPointerTaskId: 77, firstTaskPointerSectionId: 10 },
      select: { id: true },
    },
  ]);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].sectionId, 10);
  assert.equal(tasks[0].sectionTitle, "To Do");
  assert.deepEqual(assigned, [{ actorId: 99, assigneeId: 7, taskId: 77 }]);
});
