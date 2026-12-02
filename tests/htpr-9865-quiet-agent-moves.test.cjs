const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const FLAG = "htpr-9865-quiet-agent-moves";
const { getInboxTabs } = loadModule("src/utils/helperFunctions/inboxHelpers.ts");
const NOW = Date.parse("2026-12-02T12:00:00Z");
const boards = {
  15: { id: 15, title: "Hypertask Product" },
  20: { id: 20, title: "Other Board" },
};

const row = (id, extra = {}) => ({
  id: String(id),
  taskId: id,
  userId: 6,
  projectId: 15,
  project: boards[extra.projectId ?? 15],
  agentId: null,
  seen: false,
  createdAt: "2026-12-02T11:00:00Z",
  task: {
    status: "Normal",
    section: "In Progress",
    createdAt: "2026-12-01T00:00:00Z",
    sectionChangedAt: "2026-12-02T10:00:00Z",
    assignees: [],
  },
  ...extra,
});
const agentMove = (id, extra = {}) => row(id, {
  type: "TaskMoved",
  fromAgentId: "hyper-ai",
  activeNotificationTypes: ["TaskMoved"],
  agentOnlyTypes: ["TaskMoved"],
  ...extra,
});
const humanComment = (id, extra = {}) => row(id, {
  type: "Comment",
  fromUserId: 2,
  activeNotificationTypes: ["Comment"],
  agentOnlyTypes: [],
  ...extra,
});
const quiet = (rows) => rows.map((notice) => ({ ...notice, quietAgentChores: true }));
const range = (from, count) => Array.from({ length: count }, (_, i) => from + i);

const splitOf = (result, match) => {
  const tab = result.tabs.find(match);
  return tab ? result.data[tab.idx] : undefined;
};
const boardSplit = (result, projectId = 15) => splitOf(result, (tab) => tab.projectId === projectId);
const allSplit = (result) => splitOf(result, (tab) => tab.project === "All");
const agentsSplit = (result) => splitOf(result, (tab) => tab.project === "Agents");
const tabs = (rows) => getInboxTabs(rows, [], false, NOW);

test("flag file registers an Everyone improvement flag", () => {
  const definition = loadModule(`src/lib/flags/definitions/${FLAG}.ts`);
  assert.equal(definition.HTPR_9865_QUIET_AGENT_MOVES_FLAG, FLAG);
  assert.equal(definition.default.key, FLAG);
  assert.equal(definition.default.kind, "improvement");
  assert.equal(definition.default.defaultMode, "EVERYONE");
  assert.equal(definition.default.releaseRisk.risk, "small");
  assert.equal(definition.default.releaseRisk.highRisk, undefined);
});

test("flag on: a board with only agent moves gets no board tab and adds nothing to All", () => {
  const result = tabs(quiet(range(1, 5).map((id) => agentMove(id))));
  assert.equal(boardSplit(result), undefined);
  assert.deepEqual(allSplit(result), []);
  assert.deepEqual(agentsSplit(result), range(0, 5));
});

test("flag on: one human comment plus ten agent moves counts 1 in the board tab and All, 10 in Agents", () => {
  const rows = quiet([humanComment(1), ...range(2, 10).map((id) => agentMove(id))]);
  const result = tabs(rows);
  assert.deepEqual(boardSplit(result), [0]);
  assert.equal(result.tabs.find((tab) => tab.projectId === 15).length, 1);
  assert.deepEqual(allSplit(result), [0]);
  assert.equal(result.tabs.find((tab) => tab.project === "All").length, 1);
  assert.deepEqual(agentsSplit(result), range(1, 10));
});

test("flag off: agent moves still fill the board tab and All exactly as before", () => {
  const onlyMoves = tabs(range(1, 5).map((id) => agentMove(id)));
  assert.deepEqual(boardSplit(onlyMoves), range(0, 5));
  assert.deepEqual(allSplit(onlyMoves), range(0, 5));
  assert.deepEqual(agentsSplit(onlyMoves), range(0, 5));

  const mixed = tabs([humanComment(1), ...range(2, 10).map((id) => agentMove(id))]);
  assert.deepEqual(boardSplit(mixed), range(0, 11));
  assert.deepEqual(allSplit(mixed), range(0, 11));
  assert.deepEqual(agentsSplit(mixed), range(1, 10));
});

test("flag on: decisions, direct replies and muted mentions stay in the board tab and All", () => {
  const rows = quiet([
    agentMove(1, { isDecision: true }),
    row(2, {
      type: "Comment",
      fromAgentId: "hyper-ai",
      activeNotificationTypes: ["Comment"],
      agentOnlyTypes: ["Comment"],
      directReply: true,
    }),
    row(3, {
      type: "Mentioned",
      fromAgentId: "hyper-ai",
      activeNotificationTypes: ["Mentioned"],
      mutedTypes: ["Mentioned"],
    }),
    agentMove(4),
  ]);
  const result = tabs(rows);
  assert.deepEqual(boardSplit(result), [0, 1, 2]);
  assert.deepEqual(allSplit(result), [0, 1, 2]);
  assert.ok(splitOf(result, (tab) => tab.project === "Decisions").includes(0));
  assert.ok(agentsSplit(result).includes(3));
  assert.equal(agentsSplit(result).includes(1), false);
});

test("flag on: a chore-only board disappears while a board with human activity keeps its tab", () => {
  const rows = quiet([
    agentMove(1),
    agentMove(2),
    humanComment(3, { projectId: 20, project: boards[20] }),
  ]);
  const result = tabs(rows);
  assert.equal(boardSplit(result, 15), undefined);
  assert.deepEqual(boardSplit(result, 20), [2]);
  assert.deepEqual(allSplit(result), [2]);
  assert.deepEqual(agentsSplit(result), [0, 1]);
});

test("inbox read stamps rows only while the flag is on", async () => {
  const originalEnv = process.env;
  process.env = { ...originalEnv, OPENROUTER_API_KEY: "fixture-not-a-key", CRON_SECRET: "fixture-secret" };
  try {
    const date = new Date();
    const notice = (extra) => ({ id: 1, taskId: 1, userId: 985, type: "Mentioned", projectId: 7049,
      task: { uniqueIndex: 1, title: "Routine move", waitingOnUserId: null, sectionChangedAt: date, createdAt: date, lastCommentAt: date, assignees: [] },
      project: { id: 7049, title: "QA" }, createdAt: date, needsYouSource: "jev", ...extra });
    const rows = [notice({ needsYouScore: 5 }), notice({ id: 3, taskId: 2, needsYouScore: 70 })];
    let enabled = true;
    const database = { $queryRaw: async (query) => query.sql.includes("AS selected") ? [{ id: 1, needsYouScore: 95 }, { id: 3, needsYouScore: 70 }] : [],
      notification: { findMany: async ({ where }) => where.AND?.some((clause) => clause.id) ? rows : [], groupBy: async () => [] },
      task: { findMany: async () => [] }, userSetting: { findUnique: async () => null }, taskReadState: { findMany: async () => [] }, comment: { groupBy: async () => [] } };
    const entry = loadModule("src/utils/controllers/notifications/getAll.ts", {
      "@/lib/prisma": { default: database },
      "@/lib/flags": { isFeatureEnabled: async (key) => enabled && key === FLAG },
      "@/utils/controllers/notifications/quietOwnerInbox": { markQuietAgentMentions: async (_db, _userId, notices) => notices },
      "@/lib/ai/needsYouScore": { needsYouScore: () => { throw new Error("inbox reads must not call models"); } },
    }).default;

    const on = await entry("985");
    assert.equal(on.status, 200);
    assert.equal(on.json.notifications.length, 2);
    assert.ok(on.json.notifications.every((notification) => notification.quietAgentChores === true));
    assert.ok(on.json.notifications.every((notification) => notification.needsYouEnabled !== true));

    enabled = false;
    const off = await entry("985");
    assert.equal(off.status, 200);
    assert.equal(off.json.notifications.length, 2);
    assert.ok(off.json.notifications.every((notification) => !("quietAgentChores" in notification)));
  } finally {
    process.env = originalEnv;
  }
});
