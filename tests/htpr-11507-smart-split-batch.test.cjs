const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const filters = (value = "Smart") => ({
  matchFilters: "ALL",
  addedFilters: [{ type: "Labels", match: "ANY", searchPayload: [{ id: "pair", value }] }],
});
const linked = (...ids) => ids.map((id) => ({ id, board_filters: filters() }));
const orders = (...ids) => ids.map((id) => ({ id, view_order: ["keep", "pair"] }));

function fixture({ linkedViews = [], protectedViews = [], userOrders = [], rawFailures = [] }) {
  const raw = [];
  const updates = [];
  const writes = [];
  const attempts = [];
  const write = (name) => async () => { writes.push(name); };
  const update = (table) => async ({ where, data }) => {
    updates.push({ table, id: where.id, data });
    return { slug: data.slug };
  };
  const paired = {
    id: "pair", slug: "smart", project_view_id: "project-view", board_filters: filters(),
    project_view: { default_view_id: "keep", default_view_order: null },
  };
  const tx = {
    $executeRaw: async (strings, ...values) => {
      const failure = rawFailures.shift();
      if (failure) throw failure;
      const [ids, payloads] = values;
      raw.push({
        table: strings.join("?").match(/UPDATE\s+"(\w+)"/)[1],
        rows: ids.map((id, index) => [id, JSON.parse(payloads[index])]),
      });
    },
    label: {
      findMany: async () => [{ id: "pair", value: "Smart", ai_prompt: "Work", projectId: 15 }],
      findFirst: async () => null, update: write("label"), delete: write("label"),
    },
    view: {
      findFirst: async ({ where }) => (where.id === "pair" ? paired : null),
      findMany: async ({ where }) =>
        where.slug ? [] : where.userId?.not ? protectedViews : linkedViews,
      update: update("View"), delete: write("view"),
    },
    user_Project_View: {
      updateMany: write("user-link"), findMany: async () => userOrders, update: update("User_Project_View"),
    },
    view_Last_Used: { deleteMany: write("last-used") },
    taskLabel: { deleteMany: write("task-label") },
  };
  const route = loadModule("src/lib/api/project-writes/views/smart-split.ts", {
    "@/lib/api/task-writes/route": {
      taskWriteRoute: ({ operation }) => (request, session) => operation(request.body, session),
    },
    "./response": { viewWriteJson: (body, status) => ({ body, status }) },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => null },
    "@prisma/client": { Prisma: { JsonNull: null } },
    "@/lib/ai/labelClassifier": { scheduleBackfillAiLabel: () => {} },
    "@/lib/prisma": { default: {
      project: { findFirst: async () => ({ id: 15 }) },
      $transaction: async (operation) => { attempts.push(1); return operation(tx); },
    } },
    "@/lib/table-view/tableGroupByTag": { sanitizeTableGrouping: () => null },
    "@/lib/realtime/server": { broadcastBoardChange: () => {} },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": { sanitizeBoardFilters: (value) => value },
    "@/utils/controllers/projects/views/boardFilterWriteLock": { acquireBoardFilterWriteLock: async () => {} },
  });
  const send = (method) => route[method](
    { body: { projectId: 15, viewId: "pair", name: "Renamed", prompt: "Work" } }, { userId: 6 },
  );
  return { send, raw, updates, writes, attempts };
}

test("renaming a split updates every linked view in one statement", async () => {
  const fx = fixture({ linkedViews: linked("first", "second") });
  assert.equal((await fx.send("PATCH")).status, 200);
  assert.deepEqual(fx.raw, [{
    table: "View", rows: [["first", filters("Renamed")], ["second", filters("Renamed")]],
  }]);
  assert.deepEqual(fx.updates.map(({ id }) => id), ["pair"]);
});

test("deleting a split updates every affected member order in one statement", async () => {
  const fx = fixture({ userOrders: [...orders("a", "b"), { id: "c", view_order: ["keep"] }, { id: "d", view_order: null }] });
  assert.equal((await fx.send("DELETE")).status, 200);
  assert.deepEqual(fx.raw, [{ table: "User_Project_View", rows: [["a", ["keep"]], ["b", ["keep"]]] }]);
  assert.deepEqual(fx.updates, []);
});

test("single affected rows use the standard update", async () => {
  const fx = fixture({ linkedViews: linked("only"), userOrders: orders("a") });
  assert.equal((await fx.send("DELETE")).status, 200);
  assert.deepEqual(fx.raw, []);
  assert.deepEqual(fx.updates.map(({ table, id }) => [table, id]), [["View", "only"], ["User_Project_View", "a"]]);
  assert.deepEqual(fx.updates[1].data, { view_order: ["keep"] });
});

test("another member's private view blocks deletion before any write", async () => {
  const fx = fixture({ protectedViews: linked("private"), linkedViews: linked("first", "second"), userOrders: orders("a", "b") });
  assert.equal((await fx.send("DELETE")).status, 409);
  assert.deepEqual([fx.raw, fx.updates, fx.writes], [[], [], []]);
});

test("a write conflict in the bulk statement retries the transaction", async () => {
  const conflict = { code: "P2010", meta: { driverAdapterError: { cause: { kind: "TransactionWriteConflict" } } } };
  const fx = fixture({ linkedViews: linked("first", "second"), rawFailures: [conflict] });
  assert.equal((await fx.send("PATCH")).status, 200);
  assert.equal(fx.attempts.length, 2);
  assert.equal(fx.raw.length, 1);
});
