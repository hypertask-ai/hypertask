const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const VALENTIN_USER_ID = 6;
const DB_NULL = Symbol("DbNull");

const row = (overrides = {}) => ({
  id: 42,
  projectId: 15,
  section: "Valentin Review",
  status: "Normal",
  waitingOnUserId: null,
  waitingOnAgentId: null,
  waitingOnSetById: null,
  waitingOnSetAt: null,
  sectionEvents: [],
  comments: [],
  ...overrides,
});

function setup(rows) {
  const calls = { transaction: [], findMany: [], update: [] };
  const broadcasts = { board: [], task: [], inbox: [] };
  const tx = {
    task: {
      findMany: async (args) => {
        calls.findMany.push(args);
        return rows;
      },
      update: async (args) => {
        calls.update.push(args);
        return { id: args.where.id };
      },
    },
  };
  const { sweepValentinWaitingOn } = loadModule("src/utils/controllers/tasks/sweepValentinWaitingOn.ts", {
    "@prisma/client": { Prisma: { DbNull: DB_NULL } },
    "@/lib/prisma": {
      default: {
        $transaction: async (run, options) => {
          calls.transaction.push(options);
          return run(tx);
        },
      },
    },
    "@/lib/inboxDecisions": { isQuestionComment: () => false, toLines: () => [] },
    "@/lib/realtime/server": {
      broadcastBoardChange: (id) => broadcasts.board.push(id),
      broadcastTaskChange: (id) => broadcasts.task.push(id),
      broadcastInboxChange: (id) => broadcasts.inbox.push(id),
    },
  });
  return { sweep: sweepValentinWaitingOn, calls, broadcasts };
}

test("the sweep loads section events, comments and reactions with one joined read", async () => {
  const { sweep, calls } = setup([]);
  assert.equal(await sweep(), 0);
  assert.equal(calls.findMany.length, 1);
  const [query] = calls.findMany;
  assert.equal(query.relationLoadStrategy, "join");
  assert.equal(query.select.sectionEvents.take, 1);
  assert.equal(query.select.comments.where.activity.equals, DB_NULL);
  assert.ok(query.select.comments.select.reactions);
  assert.deepEqual(calls.transaction, [{ isolationLevel: "Serializable", timeout: 20_000 }]);
  assert.deepEqual(calls.update, []);
});

test("starting a wait returns only the task id and keeps the guarded write", async () => {
  const { sweep, calls, broadcasts } = setup([row()]);
  assert.equal(await sweep(), 1);
  assert.equal(calls.update.length, 1);
  const [{ where, data, select }] = calls.update;
  assert.deepEqual(select, { id: true });
  assert.deepEqual(where, { id: 42, waitingOnUserId: null, waitingOnSetById: null, waitingOnAgentId: null });
  assert.equal(data.waitingOnUserId, VALENTIN_USER_ID);
  assert.equal(data.waitingOnSetById, null);
  assert.ok(data.waitingOnSetAt instanceof Date);
  assert.deepEqual(broadcasts, { board: [15], task: [42], inbox: [VALENTIN_USER_ID] });
});

test("clearing a wait returns only the task id and keeps the guarded write", async () => {
  const { sweep, calls, broadcasts } = setup([row({ section: "Done", waitingOnUserId: VALENTIN_USER_ID })]);
  assert.equal(await sweep(), 1);
  assert.deepEqual(calls.update, [{
    where: { id: 42, waitingOnUserId: VALENTIN_USER_ID, waitingOnSetById: null, waitingOnAgentId: null },
    data: { waitingOnUserId: null, waitingOnSetById: null, waitingOnSetAt: null },
    select: { id: true },
  }]);
  assert.deepEqual(broadcasts, { board: [15], task: [42], inbox: [VALENTIN_USER_ID] });
});
