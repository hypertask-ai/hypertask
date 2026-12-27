const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

async function waitFor(check, count) {
  for (let i = 0; i < 20 && check().length < count; i += 1) await settle();
}

const slimUserSelect = { id: true, displayName: true, photoURL: true, email: true };

test("SearchForOrphanTasks joins relations with a slim user select in both branches", async () => {
  const calls = [];
  const { default: SearchForOrphanTasks } = loadModule("src/utils/controllers/tasks/getOrphanTasks.ts", {
    "@/lib/prisma": {
      default: {
        task: {
          findMany: async (args) => {
            calls.push(args);
            return [];
          },
        },
      },
    },
    "@/lib/tasks/sameBoardRelations": { stripForeignTaskRelations: (row) => row },
  });
  await SearchForOrphanTasks(15, 42, "");
  await SearchForOrphanTasks(15, 42, "term");
  assert.equal(calls.length, 2);
  for (const args of calls) {
    assert.equal(args.relationLoadStrategy, "join");
    assert.deepEqual(args.select.subTasks, { where: { status: { not: "Deleted" } } });
    assert.deepEqual(args.select.user, { select: slimUserSelect });
  }
});

test("assigneesGetAll joins relations with a slim user select and unchanged public agent select", async () => {
  const calls = [];
  const publicAgentSelect = { id: true, displayName: true };
  const { default: assigneesGetAll } = loadModule("src/utils/controllers/assignees/getAll.ts", {
    "@/lib/prisma": {
      default: {
        assignees: {
          findMany: async (args) => {
            calls.push(args);
            return [];
          },
        },
      },
    },
    "@/lib/agents/publicAgent": { publicAgentSelect },
    "@/lib/agents/visibility": { boardAgentVisibilityWhere: () => ({}) },
  });
  const result = await assigneesGetAll("42", 6);
  assert.equal(result.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].relationLoadStrategy, "join");
  assert.deepEqual(calls[0].include.user, { select: slimUserSelect });
  assert.equal(calls[0].include.agent.select, publicAgentSelect);
});

function instructionsFixture({ access, haiku }) {
  const started = [];
  const findFirstCalls = [];
  const { GET } = loadModule("src/lib/mcp/operations/projects/[projectId]/instructions/operation.ts", {
    "next/server": { NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } },
    "@/lib/api/refusal": {
      RefusalError: class RefusalError extends Error {},
      refusalOf: () => null,
      refusalResponse: () => null,
    },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/app/api/ai/_lib/planGate": {
      haiku55ModelEnabled: (userId) => {
        started.push("haiku");
        return haiku(userId);
      },
    },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (run) => run,
      validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId: null, teamScope: null }),
      checkMcpRouteRateLimit: async () => null,
    },
    "@/lib/mcp/auth": { createUnauthorizedResponse: () => ({ status: 401 }) },
    "@/app/api/ai/_lib/customInstructions": {
      assertProjectAccess: (...args) => {
        started.push("access");
        return access(...args);
      },
      withScopedProjectWrite: async () => null,
    },
    "@/lib/aiModelOptions": {
      getAiModelOptionById: (id, haikuEnabled) => ({ id: id ?? (haikuEnabled ? "haiku" : "other"), source: "test" }),
    },
    "@/lib/prisma": {
      default: {
        aI_Custom_Instructions: {
          findFirst: async (args) => {
            findFirstCalls.push(args);
            return null;
          },
        },
      },
    },
  });
  return { GET, started, findFirstCalls };
}

function invokeGet(GET) {
  return GET({}, { params: Promise.resolve({ projectId: "15" }) });
}

test("instructions GET overlaps project access and haiku gate and joins attachments", async () => {
  const accessGate = deferred();
  const haikuGate = deferred();
  const fx = instructionsFixture({
    access: () => accessGate.promise,
    haiku: () => haikuGate.promise,
  });
  const pending = invokeGet(fx.GET);
  await waitFor(() => fx.started, 2);
  assert.deepEqual([...fx.started].sort(), ["access", "haiku"]);
  assert.equal(fx.findFirstCalls.length, 0);
  haikuGate.resolve(true);
  await settle();
  assert.equal(fx.findFirstCalls.length, 0);
  accessGate.resolve();
  const response = await pending;
  assert.equal(response.status, 200);
  assert.equal(fx.findFirstCalls.length, 1);
  assert.equal(fx.findFirstCalls[0].relationLoadStrategy, "join");
});

test("instructions GET skips the instruction read when project access rejects", async () => {
  const accessGate = deferred();
  const haikuGate = deferred();
  const fx = instructionsFixture({
    access: () => accessGate.promise,
    haiku: () => haikuGate.promise,
  });
  const pending = invokeGet(fx.GET);
  await waitFor(() => fx.started, 2);
  assert.deepEqual([...fx.started].sort(), ["access", "haiku"]);
  accessGate.reject(new Error("access denied"));
  haikuGate.resolve(true);
  const response = await pending;
  assert.equal(response.status, 403);
  assert.equal(fx.findFirstCalls.length, 0);
});
