const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const flush = () => new Promise((resolve) => setImmediate(resolve));
const fail = (message) => async () => { throw new Error(message); };

function deferred() {
  let resolve, reject;
  const promise = new Promise((onResolve, onReject) => { resolve = onResolve; reject = onReject; });
  return { promise, resolve, reject };
}

function recorder(replies) {
  const started = [];
  const run = async (name, fallback = null) => {
    started.push(name);
    return replies[name] ? replies[name]() : fallback;
  };
  return { started, run };
}

function gatesFor(names) {
  const gates = Object.fromEntries(names.map((name) => [name, deferred()]));
  const replies = Object.fromEntries(names.map((name) => [name, () => gates[name].promise]));
  return { gates, replies };
}

function onboarding(context, replies = {}, { planLimitsEnabled = false } = {}) {
  const { started, run } = recorder(replies);
  const assigned = [];
  context.mock.method(console, "log", () => {});
  context.mock.method(console, "error", () => {});
  const api = loadModule("src/utils/controllers/users/completeOnboardingStep.ts", {
    "@/lib/identity": { userIdSchema: { parse: (v) => v } },
    "@/lib/telemetry/savedWork": {
      enqueueBoardCreated: async () => ({ id: "intent-1" }),
      processAnalyticsIntentSoon: () => {},
    },
    "@/utils/helperFunctions/helperFunctions": { getSequentialLetters: () => "BRD" },
    "@/lib/configs/general.config": { generalConfig: { hyperAiId: 99 } },
    "@/lib/mcp/boards/createBoardFromManifest": {
      createBoardFromManifest: async () => ({ board: { id: 55 }, tasks: [{ id: 88 }] }),
    },
    "../projects/create": { createProjectViewAndCreateDefault: () => {} },
    "../projects/createProjectWithStableName": {
      createProvisionedProjectWithStableName: async () => ({ id: 44, uniqueIdentifier: "BRD" }),
    },
    "../tasks/createTaskCore": {
      createProvisionedTaskCore: async () => ({ task: { id: 77 } }),
    },
    "../assignees/assign": {
      default: async (actor, assigneeId, taskId) => { assigned.push({ actorId: actor.id, assigneeId, taskId }); },
    },
    "@/utils/controllers/logs/createLog": { default: () => started.push("team-log") },
    "@/utils/controllers/logs/quietPersonalLog": { logPersonal: async () => {}, recordId: (id) => id },
    "@/lib/planLimits": { isPlanLimitsEnabled: async () => planLimitsEnabled, isPlanLimitReachedError: () => false },
    "@/lib/stripeCustomerName": { stripeCustomerName: () => "New" },
    "@/lib/subscription": { stripe: { customers: { retrieve: async () => ({ id: "cus_1" }) } } },
    "@/lib/prisma": {
      default: {
        googleAccount: { findFirst: async () => ({ id: "account-1", stripe_customer_id: "cus_1" }) },
        team: { create: async () => ({ id: "team-1", title: "Team" }) },
        team_Activity: { create: ({ data }) => run(`team:${data.teamId}`) },
        user_Activity: { update: ({ where }) => run(`user:${where.userId}`) },
        project: {
          findUniqueOrThrow: ({ where }) => run(`project-read:${where.id}`, { id: where.id }),
          update: ({ where }) => run(`project-update:${where.id}`, { id: where.id }),
        },
        user: {
          findUnique: ({ where }) => run(`user-read:${where.id}`, { id: where.id }),
        },
        section: {
          create: ({ data }) => run(`section:${data.section_title}`, { id: data.ranking.length, section_title: data.section_title }),
        },
      },
    },
  });
  return { started, assigned, api };
}

test("onboarding starts the team and user activity writes together", async (context) => {
  const { gates, replies } = gatesFor(["team:team-1", "user:7"]);
  const h = onboarding(context, replies);
  const result = h.api.CompleteOnboardingFirstStep({ id: 7 }, "Team", "Board", "Just me", "Founder", { createInitialBoard: false });
  await flush();
  assert.deepEqual(h.started, ["team:team-1", "user:7"]);
  for (const gate of Object.values(gates)) gate.resolve(null);
  assert.deepEqual(await result, { Project: null, Team: { id: "team-1", title: "Team" } });
  assert.deepEqual(h.started, ["team:team-1", "user:7", "team-log"]);
});

test("onboarding reports the team activity failure ahead of user activity failure", async (context) => {
  const h = onboarding(context, { "team:team-1": fail("team"), "user:7": fail("user") });
  await assert.rejects(
    h.api.CompleteOnboardingFirstStep({ id: 7 }, "Team", "Board", "Just me", "Founder", { createInitialBoard: false }),
    { message: "team" }
  );
  assert.deepEqual(h.started, ["team:team-1", "user:7"]);
});

test("sample board overlaps project load and hyperAi lookup", async (context) => {
  const { gates, replies } = gatesFor(["project-read:55", "user-read:99"]);
  const h = onboarding(context, replies, { planLimitsEnabled: true });
  const pending = h.api.createOnboardingSampleBoardProject({
    exist_user: { id: 7, email: "a@b.test", displayName: "A" },
    boardTitle: "Board",
    Team: { id: "team-1", title: "Team" },
    googleAccount: { id: "account-1" },
  });
  await flush();
  assert.deepEqual(h.started, ["project-read:55", "user-read:99"]);
  gates["project-read:55"].resolve({ id: 55 });
  gates["user-read:99"].resolve({ id: 99 });
  assert.deepEqual(await pending, { id: 55 });
  assert.deepEqual(h.assigned, [{ actorId: 99, assigneeId: 7, taskId: 88 }]);
});

test("provisioned sample board creates starter sections in parallel and overlaps pointer update with hyperAi lookup", async (context) => {
  const sectionNames = ["section:To Do", "section:In Progress", "section:Done"];
  const { gates, replies } = gatesFor([...sectionNames, "project-update:44", "user-read:99"]);
  const h = onboarding(context, replies);
  const pending = h.api.createProvisionedOnboardingSampleBoardProject({
    exist_user: { id: 7, email: "a@b.test", displayName: "A" },
    boardTitle: "Board",
    Team: { id: "team-1", title: "Team" },
    googleAccount: { id: "account-1" },
  });
  await flush();
  assert.deepEqual(h.started, sectionNames);
  gates["section:To Do"].resolve({ id: 10, section_title: "To Do" });
  gates["section:In Progress"].resolve({ id: 11, section_title: "In Progress" });
  gates["section:Done"].resolve({ id: 12, section_title: "Done" });
  await flush();
  await flush();
  assert.deepEqual(h.started.slice(-2), ["project-update:44", "user-read:99"]);
  gates["project-update:44"].resolve({ id: 44 });
  gates["user-read:99"].resolve({ id: 99 });
  assert.deepEqual(await pending, { id: 44, uniqueIdentifier: "BRD" });
  assert.deepEqual(h.assigned, [{ actorId: 99, assigneeId: 7, taskId: 77 }]);
});
