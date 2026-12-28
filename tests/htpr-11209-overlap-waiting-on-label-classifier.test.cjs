const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const { load } = require("./task-route-loader.cjs");

const AGENT_ID = "11111111-1111-4111-8111-111111111111";
const settle = () => new Promise((resolve) => setImmediate(resolve));

function waitingOnWorld({ task = {}, results = {} } = {}) {
  const started = [], inboxes = [], updates = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const gated = (name, fallback) => async () => {
    started.push(name);
    await gate;
    return name in results ? results[name] : fallback;
  };
  const db = {
    task: {
      findFirst: async () => ({ projectId: 15, waitingOnUserId: null, waitingOnAgentId: null, blockerCommentId: null, ...task }),
      update: async ({ data }) => { updates.push(data); return { id: 42, ...data }; },
    },
    comment: { findFirst: gated("comment", { id: 900 }) },
    user: { findUnique: gated("user", { displayName: "Ada" }) },
    agent: { findFirst: gated("waitingAgent", null), findUnique: gated("agent", { userId: 19 }) },
    notification: { findMany: gated("mentions", [{ userId: 6 }]) },
    $transaction: async (run) => run(db),
  };
  const { setTaskWaitingOn } = load("src/lib/tasks/setWaitingOn.ts", {
    "@/lib/prisma": { default: db },
    "@prisma/client": { Prisma: { DbNull: null } },
    "@/lib/realtime/server": { broadcastBoardChange() {}, broadcastTaskChange() {}, broadcastInboxChange: (id) => inboxes.push(id) },
    "@/lib/mcp/tasks/services": { validateProjectMemberIds: gated("member", { invalidIds: [], error: null }) },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/utils/controllers/activities/createActivity": { default: async () => {} },
    "@/lib/agents/activityAttribution": { actingAgentSelect: {} },
  });
  return { run: (input) => setTaskWaitingOn({ taskId: 42, currentUser: { id: 9 }, ...input }), release, started, inboxes, updates };
}

test("waiting-on member, user, and acting-agent lookups all start before any resolves", async () => {
  const world = waitingOnWorld({ task: { blockerCommentId: 900 } });
  const pending = world.run({ userId: 7, blockerCommentId: null, reason: "Resolved", agentId: AGENT_ID });
  await settle();
  assert.deepEqual([...world.started].sort(), ["agent", "member", "user"]);
  assert.deepEqual(world.updates, []);
  world.release();
  assert.equal((await pending).status, 200);
  assert.equal(world.updates[0].waitingOnUserId, 7);
});

test("the previous agent and the mentions are read together after the write", async () => {
  const world = waitingOnWorld({ task: { waitingOnAgentId: AGENT_ID, blockerCommentId: 900 } });
  const pending = world.run({ userId: null, blockerCommentId: null });
  await settle();
  assert.equal(world.updates.length, 1);
  assert.deepEqual([...world.started].sort(), ["agent", "mentions"]);
  world.release();
  assert.equal((await pending).status, 200);
  assert.deepEqual([...world.inboxes].sort((a, b) => a - b), [6, 19]);
});

const notMember = { member: { invalidIds: [7], error: null } };
for (const [name, input, results, status, message, skipped] of [
  ["a bad blocker wins over two targets", { userId: 7, waitingAgentId: AGENT_ID, blockerCommentId: 1 }, { comment: null }, 400, /Blocker comment/, ["member", "waitingAgent"]],
  ["a bad blocker wins over a non-member", { userId: 7, blockerCommentId: 1 }, { comment: null, ...notMember }, 400, /Blocker comment/, []],
  ["two targets are refused", { userId: 7, waitingAgentId: AGENT_ID }, {}, 400, /not both/, ["member", "waitingAgent"]],
  ["a malformed agent id never reaches the database", { waitingAgentId: "nope" }, {}, 400, /must be a UUID/, ["waitingAgent"]],
  ["an agent outside the board is refused", { waitingAgentId: AGENT_ID }, {}, 400, /Agent is not a member/, []],
  ["an oversized user id is still a non-member", { userId: 3_000_000_000 }, notMember, 400, /is not a member/, ["user"]],
  ["a missing board keeps its own status", { userId: 7 }, { member: { invalidIds: null, error: { status: 404, message: "Project gone" } } }, 404, /Project gone/, []],
]) {
  test(`waiting-on refusals: ${name}`, async () => {
    const world = waitingOnWorld({ results });
    world.release();
    const result = await world.run(input);
    assert.equal(result.status, status);
    assert.match(result.body.message, message);
    assert.deepEqual(world.started.filter((lookup) => skipped.includes(lookup)), []);
    assert.deepEqual(world.updates, []);
  });
}

function classifierWorld({ agentId = null, labels = [{ id: "bug", ai_prompt: "Broken" }] } = {}) {
  const queries = [];
  const query = (name, value) => async (args) => { queries.push([name, args?.relationLoadStrategy]); return value; };
  const task = { id: 1, projectId: 3, userId: 6, agentId, title: "T", description: "", updatedAt: new Date(0), description_: null, project: { teamId: "team" } };
  const { classifyTaskAiLabels } = loadModule("src/lib/ai/labelClassifier.ts", {
    "@/lib/prisma": { default: {
      task: { findFirst: query("task", task) },
      label: { findMany: query("labels", labels) },
      user: { findUnique: query("actor", { id: 100 }) },
    } },
    "@/lib/net/downloadWithoutBrotli": {},
    "@/app/api/ai/_lib/aiFunding": {},
    "@/app/api/ai/_lib/planAllowancePolicy": {},
    "@/app/api/ai/_lib/byokKeys": {},
    "@/app/api/ai/_lib/planGate": {},
    "@/app/api/ai/_lib/modelProvider": {},
    "@/app/api/ai/_lib/sharedAllowance": {},
    "@/app/api/ai/_lib/allowanceError": {},
    "@/app/api/ai/_lib/taskContent": { convertHtmlToText: (value) => value },
    "@/lib/ai/batch/batchJobs": {},
    "@/lib/ai/labelClassifierBatch": {},
    "@/lib/configs/general.config": { generalConfig: { hyperAiId: 100 } },
    "@/lib/realtime/server": {},
    "@/lib/agentWebhooks/outbox": {},
    "@/utils/controllers/activities/createLabelActivity": {},
    "@vercel/functions": {},
    ai: {},
  });
  return { run: (trigger) => classifyTaskAiLabels(1, 3, new Set(), trigger), queries };
}

test("an agent's edit skips classification without any query", async () => {
  const world = classifierWorld();
  await world.run({ agentId: AGENT_ID });
  assert.deepEqual(world.queries, []);
});

test("an agent-created task is skipped after one joined task read", async () => {
  const world = classifierWorld({ agentId: AGENT_ID });
  await world.run({ skipAgentCreated: true });
  assert.deepEqual(world.queries, [["labels", undefined], ["task", "join"]]);
});

test("a board without AI labels never reads the task", async () => {
  const world = classifierWorld({ labels: [] });
  await world.run({ skipAgentCreated: true });
  assert.deepEqual(world.queries, [["labels", undefined]]);
});
