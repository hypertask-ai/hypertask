const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const settle = () => new Promise((resolve) => setImmediate(resolve));

function harness({ results = {}, gate, ungated } = {}) {
  const events = [];
  const read = (name, value) => async () => {
    events.push(name);
    if (name !== ungated) await gate?.promise;
    const result = name in results ? results[name] : value;
    if (result instanceof Error) throw result;
    return result;
  };
  const stubs = {
    ai: { tool: (definition) => definition },
    "@/lib/prisma": { default: {
      user: { findUnique: read("user", { id: 6 }) },
      task: { findUnique: async () => ({ id: 42, projectId: 16, uniqueIndex: 5 }) },
      docVersion: {
        findMany: read("versions", [{ id: 3, version: 2, contentHtml: "Old" }]),
        findFirst: read("snapshot", { contentHtml: "Old", version: 2 }),
      },
    } },
    "@/lib/mcp/tasks/services": {
      validateProjectAccess: read("access", { error: null }),
      getSectionForTask: read("section", { section: { id: 101 }, error: null }),
    },
    "@/utils/controllers/tasks/moveToDifferentBoard": {
      moveTaskToDifferentBoard: async (move) => {
        events.push(`move:${move.taskId}:${move.targetProjectId}:${move.targetSectionId}`);
        return { success: true };
      },
    },
    "@/utils/controllers/pages/htmlToMarkdown": { htmlToMarkdown: (html) => html },
    "@/utils/controllers/description/common-description-create": { default: async () => { events.push("restore"); } },
    "@/lib/realtime/server": { broadcastBoardChange: () => {}, broadcastTaskChange: () => {} },
    "@/lib/mcp/tasks/mappers": { taskDetailInclude: () => ({}) },
    "@/lib/mcp/boards/links": { buildMcpTaskUrl: (board, index) => `ticket:${board}/${index}` },
    "@/lib/ai/tools/constants": { TOOL_TASK_ID_DESCRIPTION: "Ticket id" },
    "@/lib/ai/tools/execution": {
      withToolErrors: (execute) => execute,
      resolveTaskForTool: read("task", { task: { id: 42, projectId: 15 } }),
    },
    "@/lib/ai/tools/helpers": {
      buildActivityUser: (user) => user, mapTaskToDetail: (task) => task, sanitizeForJson: (value) => value,
    },
    "@/lib/mcp/tasks/previousTicketNumbers": { nameMovedTicketKeys: async (_userId, tasks) => tasks },
  };
  const context = { sendStatus: () => {}, user: { id: 6 }, actingAgentId: null };
  const run = (file, factory, name) => (input) =>
    loadModule(`src/lib/ai/tools/${file}.ts`, stubs)[factory](context)[name].execute(input);
  return {
    events,
    move: run("moveTaskBetweenBoards", "createMoveTaskBetweenBoardsTool", "hypertask_move_task_between_boards"),
    history: run("taskDescriptionHistory", "createTaskDescriptionHistoryTool", "hypertask_task_description_history"),
  };
}

test("a board move starts all four lookups together and then moves the ticket", async () => {
  const gate = Promise.withResolvers();
  const h = harness({ gate });
  const pending = h.move({ task_id: 42, target_project_id: 16 });
  await settle();
  assert.deepEqual([...h.events].sort(), ["access", "section", "task", "user"]);
  gate.resolve();
  const result = await pending;
  assert.equal(result.success, true);
  assert.equal(result.url, "ticket:16/5");
  assert.equal(h.events.at(-1), "move:42:16:101");
});

test("a board move reports the ticket error first when later lookups reject", async () => {
  const failed = new Error("later lookup failed");
  const h = harness({ results: { task: { error: "Ticket missing" }, access: failed, section: failed, user: failed } });
  assert.deepEqual(await h.move({ task_id: 42, target_project_id: 16 }), { success: false, error: "Ticket missing" });
  assert.equal(h.events.some((name) => name.startsWith("move:")), false);
});

for (const [input, name] of [[{ action: "versions" }, "versions"], [{ action: "restore", version_id: 3 }, "snapshot"]]) {
  test(`description ${input.action} overlaps the access check and hides read errors when denied`, async () => {
    const gate = Promise.withResolvers();
    const h = harness({ gate, ungated: "task" });
    const pending = h.history(input);
    await settle();
    assert.deepEqual(h.events, ["task", "access", name]);
    gate.resolve();
    assert.equal((await pending).success, true);

    const denied = harness({ results: { access: { error: { message: "Denied" } }, [name]: new Error("read failed") } });
    assert.deepEqual(await denied.history(input), { success: false, error: "Task not found or access denied" });
    assert.equal(denied.events.includes("restore"), false);
  });
}

test("a restore without a version id keeps its error and reads no snapshot", async () => {
  const h = harness();
  assert.deepEqual(await h.history({ action: "restore" }), { success: false, error: "version_id is required for restore" });
  assert.deepEqual(h.events, ["task", "access"]);
});

test("inbox receipts are read together once per token and must all exist", async () => {
  const gate = Promise.withResolvers();
  const keys = [];
  const stored = { "ai_inbox_list:6:s:a": "[1,2]", "ai_inbox_list:6:s:b": "[3]" };
  const redis = { get: async (key) => { keys.push(key); await gate.promise; return stored[key] ?? null; } };
  const { inboxListCoversBatch } = loadModule("src/lib/ai/tools/inboxListReceipt.ts", { "@/lib/redis": { getRedis: async () => redis } });
  const pending = inboxListCoversBatch(6, "s", ["a", "b", "a"], [1, 3]);
  await settle();
  assert.deepEqual(keys, Object.keys(stored));
  gate.resolve();
  assert.equal(await pending, true);
  assert.equal(await inboxListCoversBatch(6, "s", ["a", "missing"], [1]), false);
});
