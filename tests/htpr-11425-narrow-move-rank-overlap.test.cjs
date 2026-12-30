const test = require("node:test");
const assert = require("node:assert/strict");
const { NextResponse } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const agentRow = { id: "runner-6", userId: 985, displayName: "Runner 6", photoURL: null };
const moveBody = { taskId: 42, section_title: "Done", sectionId: 8, projectId: 15 };
const tick = () => new Promise((resolve) => setImmediate(resolve));

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function fixture({
  agentId = null,
  task = { projectId: 15 },
  section = { id: 8 },
  readAgent = async () => agentRow,
  readTopTask = async () => ({ ranking: "rank-old" }),
} = {}) {
  const calls = { agent: [], topTask: [], generateRank: [], write: [] };
  const { PUT } = loadModule("src/lib/api/task-writes/move.ts", {
    "next/server": { NextResponse },
    "@/lib/prisma": { default: {
      task: {
        findUnique: async () => task,
        findFirst: (args) => { calls.topTask.push(args); return readTopTask(); },
      },
      section: { findFirst: async () => section },
      agent: { findUnique: (args) => { calls.agent.push(args); return readAgent(); } },
    } },
    "@/utils/generateRank": { default: (...args) => { calls.generateRank.push(args); return "rank-new"; } },
    "@/utils/controllers/notifications/creation-service/createAndSendNotificationTaskMove": { default: async () => {} },
    "@/utils/controllers/tasks/single": { updateTaskSingle: async (update, _user, writeAgentId, options) => {
      calls.write.push({ ranking: update.ranking, agentId: writeAgentId, fromAgent: options.taskMovedActivity.fromAgent });
      return { status: 200, json: { id: update.id } };
    } },
    "@/lib/realtime/server": { broadcastBoardChange: async () => {}, broadcastTaskChange: async () => {} },
    "@/lib/api/errorMessage": { toErrorMessage: (_data, fallback) => fallback },
    "@/lib/auth/sessionUserRecord": {},
    "@/lib/auth/resolveActingAgent": { resolveActingAgent: () => ({ ok: true, agentId }) },
    "./route": { taskWriteRoute: (definition) => definition },
  });
  const move = (body = {}) => PUT.operation({ ...moveBody, ...body }, { user: { id: 985 }, session: {} });
  return { calls, move };
}

test("agent and top rank reads both start before either resolves", async () => {
  const agentRead = deferred();
  const topTaskRead = deferred();
  const { calls, move } = fixture({
    agentId: "runner-6",
    readAgent: () => agentRead.promise,
    readTopTask: () => topTaskRead.promise,
  });
  const pending = move();
  await tick();
  const started = { agent: calls.agent.length, topTask: calls.topTask.length, write: calls.write.length };
  topTaskRead.resolve({ ranking: "rank-old" });
  await tick();
  const writesBeforeAgent = calls.write.length;
  agentRead.resolve(agentRow);
  const response = await pending;

  assert.deepEqual(started, { agent: 1, topTask: 1, write: 0 });
  assert.equal(writesBeforeAgent, 0);
  assert.equal(response.status, 200);
  assert.deepEqual(calls.generateRank, [["rank-old", undefined]]);
  assert.deepEqual(calls.write, [{ ranking: "rank-new", agentId: "runner-6", fromAgent: agentRow }]);
});

test("top rank read selects only the ranking and is skipped for people without an agent", async () => {
  const { calls, move } = fixture();
  assert.equal((await move()).status, 200);
  assert.deepEqual(calls.topTask, [{
    where: { sectionId: 8, status: "Normal" },
    orderBy: { ranking: "desc" },
    select: { ranking: true },
  }]);
  assert.deepEqual(calls.agent, []);
  assert.deepEqual(calls.write, [{ ranking: "rank-new", agentId: null, fromAgent: null }]);
});

test("empty ranking in an empty section still generates a first rank", async () => {
  const { calls, move } = fixture({ readTopTask: async () => null });
  assert.equal((await move({ ranking: "" })).status, 200);
  assert.equal(calls.topTask.length, 1);
  assert.deepEqual(calls.generateRank, [[undefined, undefined]]);
  assert.equal(calls.write[0].ranking, "rank-new");
});

test("supplied ranking skips the top rank read and is written unchanged", async () => {
  const { calls, move } = fixture({ agentId: "runner-6" });
  assert.equal((await move({ ranking: "rank-explicit" })).status, 200);
  assert.deepEqual(calls.topTask, []);
  assert.deepEqual(calls.generateRank, []);
  assert.equal(calls.agent.length, 1);
  assert.deepEqual(calls.write, [{ ranking: "rank-explicit", agentId: "runner-6", fromAgent: agentRow }]);
});

for (const [name, state] of [
  ["missing task", { task: null }],
  ["task on another board", { task: { projectId: 99 } }],
  ["missing section", { section: null }],
]) {
  test(`${name} answers 400 without agent or rank reads`, async () => {
    const { calls, move } = fixture({ agentId: "runner-6", ...state });
    assert.equal((await move()).status, 400);
    assert.deepEqual(calls, { agent: [], topTask: [], generateRank: [], write: [] });
  });
}
