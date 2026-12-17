const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("description versions starts task and version reads in parallel with join and 404s without agent lookup", async () => {
  const started = [];
  const gates = { task: deferred(), versions: deferred() };
  const args = {};
  let agentCalls = 0;
  const prisma = {
    task: { findFirst: async (value) => { started.push("task"); args.task = value; return gates.task.promise; } },
    docVersion: { findMany: async (value) => { started.push("versions"); args.versions = value; return gates.versions.promise; } },
    agent: { findMany: async () => { agentCalls += 1; return []; } },
  };
  const { GET } = loadModule("src/app/api/tasks/[taskId]/description-versions/route.ts", {
    "next/server": { NextRequest: class {}, NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } },
    "@/lib/prisma": { default: prisma },
    "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run() },
    "@/utils/controllers/projects/getAllIncludes": { ["getProject" + "Where"]: () => ({}) },
    "@/lib/auth/currentUser": { loadCurrentUser: async () => ({ userId: 1, agentId: null }) },
    "@/lib/api/response": { jsonError: (error, status) => ({ error, status }), unauthorized: () => ({ status: 401 }) },
    "@/lib/parsePositiveInt": { parsePositiveInt: () => 12 },
    "@/utils/controllers/tasks/assertTaskAccess": { taskAccessWhere: () => ({}) },
  });
  const pending = GET({ headers: new Headers() }, { params: Promise.resolve({ taskId: "12" }) });
  await settle();
  assert.deepEqual([...started].sort(), ["task", "versions"]);
  assert.equal(args.task.relationLoadStrategy, "join");
  assert.equal(args.versions.relationLoadStrategy, "join");
  gates.task.resolve(null);
  gates.versions.resolve([]);
  const response = await pending;
  assert.equal(response.status, 404);
  assert.equal(agentCalls, 0);
});

test("allowance policy joins team reads and skips user lookup when joined uid is present", async () => {
  const teamSelects = [];
  let userLookups = 0;
  let plan = null;
  const subscriptionPlan = [{
    subscriptionId: "sub",
    subscriptionStatus: "active",
    subscriptionItemId: "item",
    subscriptionObject: { items: { data: [{ id: "item", quantity: 1, price: { id: "price_1U7MmqIhmcH60VccoCD7iFea" } }] } },
  }];
  const prisma = {
    team: { findUnique: async (value) => {
      teamSelects.push(value);
      if (value.select.members && value.select.subscriptionPlan) {
        return { id: "team-paid", googleAccount: { userId: 1 }, members: [{ userId: 1 }, { userId: 2 }], activeSubscriptionPlanId: "sub", activeSubscriptionPlanItemId: "item", subscriptionPlan };
      }
      if (value.select.members) return { googleAccount: { userId: 1 }, members: [{ userId: 1 }, { userId: 2 }, { userId: 2 }] };
      return { googleAccount: { userId: 1, user: { uid: "owner-firebase" } }, compedUntil: null, compedPlan: "Pro" };
    } },
    user: { findUnique: async () => { userLookups += 1; return { uid: "owner-firebase" }; } },
  };
  const policy = loadModule("src/app/api/ai/_lib/planAllowancePolicy.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/redis": { getRedis: async () => ({
      eval: async (_script, _count, _key, quantity) => Number(quantity),
      get: async () => 0,
    }) },
    "@/app/api/ai/_lib/planGate": { storePlanIdForProject: async () => plan },
  });
  assert.equal(await policy.freeAutomaticAiLimitsEnabled("team-owner"), true);
  assert.equal(userLookups, 0);
  assert.equal((await policy.resolveTeamAllowancePolicy("team-paid", "managed")).monthlyUsd, 10);
  plan = "BYOK";
  assert.equal((await policy.resolveTeamAllowancePolicy("team-byok", "shared")).monthlyUsd, 5);
  assert.equal(teamSelects.length, 3);
  assert.ok(teamSelects.every((value) => value.relationLoadStrategy === "join"));
  assert.ok(teamSelects.some((value) => !value.select.members));
  assert.ok(teamSelects.some((value) => value.select.members && !value.select.subscriptionPlan));
  assert.ok(teamSelects.some((value) => value.select.members && value.select.subscriptionPlan));
});
