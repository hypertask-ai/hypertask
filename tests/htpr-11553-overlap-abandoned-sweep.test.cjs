const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const ID_ONLY = { id: true };
const OLD = "2026-01-01T00:00:00.000Z";

function ticket(id, projectId, overrides = {}) {
  return {
    id, projectId, section: "In Progress", status: "Normal", userId: 6,
    sectionChangedAt: OLD, createdAt: OLD, lastCommentAt: null, lastRunAt: null, liveLeaseAt: null,
    assignees: [], pullRequests: [], comments: [], sectionEvents: [], labels: [], recentAlerts: 0,
    ...overrides,
  };
}

function harness({ rows = {}, beforeSnapshot = async () => {} } = {}) {
  const calls = { snapshots: [], events: [], comments: [], warnings: [], moves: [] };
  const record = (bucket) => async (query) => {
    bucket.push(query);
    return { id: bucket.length };
  };
  const tx = {
    $queryRaw: async (query) => Object.values(rows).flat().filter((row) => query.values.includes(row.id)),
    task: {
      updateMany: async (query) => {
        calls.moves.push(query);
        return { count: 1 };
      },
    },
    taskSectionEvent: { create: record(calls.events) },
    assignees: { deleteMany: async () => ({ count: 0 }) },
    comment: { create: record(calls.comments) },
  };
  const prisma = {
    $queryRaw: async (query) => {
      const sql = (query.strings ?? query).join("?");
      if (sql.includes('FROM "Section"')) {
        return [{ id: 10, projectId: 15, title: "Improvements" }, { id: 20, projectId: 4060, title: "Backlog" }];
      }
      if (sql.includes("AS n FROM")) return [{ n: 0 }];
      const projectId = query.values.find((value) => value === 15 || value === 4060);
      calls.snapshots.push(projectId);
      await beforeSnapshot(projectId);
      return rows[projectId] ?? [];
    },
    $transaction: async (run) => run(tx),
    comment: { create: record(calls.warnings) },
  };
  const { sweepAbandonedWork } = loadModule("src/lib/abandonedWork/sweep.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/agentRuns/cleanup": {
      closeTaskAgentRuns: async () => ({ deliveryIds: [] }),
      expireStaleAgentTaskRuns: async () => 0,
    },
    "@/lib/agentWebhooks/outbox": { publishAgentWebhookDeliveries: async () => {} },
    "@/lib/mcp/tasks/agentMutationFence": { lockAgentMutationFence: async () => {} },
    "@/lib/realtime/server": { broadcastBoardChange: async () => {}, broadcastTaskChange: async () => {} },
  });
  return { calls, sweepAbandonedWork };
}

test("board snapshots overlap and results keep the board order", async () => {
  let releaseFirst;
  const secondStarted = new Promise((resolve) => { releaseFirst = resolve; });
  let timer;
  const sequential = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("board snapshots ran one after another")), 2000);
  });
  const { calls, sweepAbandonedWork } = harness({
    rows: { 15: [ticket(101, 15)], 4060: [ticket(201, 4060), ticket(202, 4060)] },
    beforeSnapshot: async (projectId) => {
      if (projectId === 4060) releaseFirst();
      else await Promise.race([secondStarted, sequential]);
    },
  });
  try {
    const { boards } = await sweepAbandonedWork({ dryRun: true });
    assert.deepEqual(calls.snapshots, [15, 4060]);
    assert.deepEqual(boards.map((board) => [board.projectId, board.inProgress]), [[15, 1], [4060, 2]]);
    assert.deepEqual([calls.moves, calls.events, calls.comments, calls.warnings], [[], [], [], []]);
  } finally {
    clearTimeout(timer);
  }
});

test("releasing abandoned work on each board returns only ids from its writes", async () => {
  const { calls, sweepAbandonedWork } = harness({
    rows: { 15: [ticket(101, 15)], 4060: [ticket(201, 4060)] },
  });
  const { boards } = await sweepAbandonedWork();
  assert.deepEqual(boards.map((board) => [board.projectId, board.released, board.failed]), [[15, 1, 0], [4060, 1, 0]]);
  assert.deepEqual(calls.events, [
    { data: { taskId: 101, from: "In Progress", to: "Improvements", userId: 6 }, select: ID_ONLY },
    { data: { taskId: 201, from: "In Progress", to: "Backlog", userId: 6 }, select: ID_ONLY },
  ]);
  assert.deepEqual(calls.comments.map(({ data, select }) => [data.taskId, data.commentText, select]), [
    [101, "Returned abandoned work to Improvements.", ID_ONLY],
    [201, "Returned abandoned work to Backlog.", ID_ONLY],
  ]);
});

test("a capacity warning returns only the id of its comment", async () => {
  const held = Array.from({ length: 200 }, (_, index) => ticket(1000 + index, 15, { liveLeaseAt: new Date().toISOString() }));
  const { calls, sweepAbandonedWork } = harness({ rows: { 15: held } });
  const { boards } = await sweepAbandonedWork();
  assert.deepEqual(boards.map((board) => board.capacityWarning), [true, false]);
  assert.equal(calls.warnings.length, 1);
  assert.equal(calls.warnings[0].data.taskId, 1000);
  assert.match(calls.warnings[0].data.commentText, /^Abandoned work capacity: board 15 has 200 tickets/);
  assert.deepEqual(calls.warnings[0].select, ID_ONLY);
});
