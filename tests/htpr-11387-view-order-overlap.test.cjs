const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const tick = () => new Promise((resolve) => setImmediate(resolve));
const accessRefusal = "You do not have access to this board";
const adminRefusal = "Only the board owner or an admin can set the default view order";
const requested = ["saved", "missing", "builtin:overdue"];
const allowedOrder = ["saved", "builtin:overdue"];

const operations = [
  { name: "saveUserViewOrder", args: [requested], refusal: accessRefusal, effects: ["filter", "upsert"], result: allowedOrder },
  { name: "resetUserViewOrder", args: [], refusal: accessRefusal, effects: ["updateMany"], result: undefined },
  { name: "saveDefaultViewOrder", args: [requested], refusal: adminRefusal, effects: ["filter", "update"], result: allowedOrder },
];

function harness({ name, args }) {
  const started = [];
  const effects = [];
  const gates = { access: Promise.withResolvers(), view: Promise.withResolvers() };
  const gated = (label) => () => {
    started.push(label);
    return gates[label].promise;
  };
  const effect = (label, value) => async () => {
    effects.push(label);
    return value;
  };
  const viewOrder = loadModule("src/utils/controllers/projects/views/viewOrder.ts", {
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: (userId) => ({ ownerId: userId }) },
    "@/lib/prisma": { default: {
      project: { findFirst: gated("access") },
      project_View: { findUnique: gated("view"), update: effect("update", {}) },
      view: { findMany: effect("filter", [{ id: "saved" }]) },
      user_Project_View: { upsert: effect("upsert", {}), updateMany: effect("updateMany", { count: 1 }) },
    } },
  });
  return { started, effects, gates, ViewOrderError: viewOrder.ViewOrderError, run: () => viewOrder[name](15, 7, ...args) };
}

for (const operation of operations) {
  for (const [first, second] of [["access", "view"], ["view", "access"]]) {
    test(`${operation.name} starts both lookups together and writes only after both when ${first} settles first`, async () => {
      const h = harness(operation);
      const rows = { access: { id: 15 }, view: { id: "pv" } };
      const pending = h.run();
      await tick();
      assert.deepEqual(h.started, ["access", "view"]);
      h.gates[first].resolve(rows[first]);
      await tick();
      assert.deepEqual(h.effects, []);
      h.gates[second].resolve(rows[second]);
      assert.deepEqual(await pending, operation.result);
      assert.deepEqual(h.effects, operation.effects);
    });
  }

  for (const [label, settleView] of [
    ["a configured view", (gate) => gate.resolve({ id: "pv" })],
    ["a missing view", (gate) => gate.resolve(null)],
    ["a failed view lookup", (gate) => gate.reject(new Error("view lookup down"))],
  ]) {
    test(`${operation.name} refuses with 403 over ${label}`, async () => {
      const h = harness(operation);
      const refused = assert.rejects(h.run(), (error) => {
        assert.ok(error instanceof h.ViewOrderError);
        assert.equal(error.status, 403);
        assert.equal(error.message, operation.refusal);
        return true;
      });
      settleView(h.gates.view);
      await tick();
      h.gates.access.resolve(null);
      await refused;
      assert.deepEqual(h.effects, []);
    });
  }

  test(`${operation.name} surfaces a failed access lookup over a failed view lookup`, async () => {
    const h = harness(operation);
    const failure = new Error("access lookup down");
    const failed = assert.rejects(h.run(), (error) => error === failure);
    h.gates.view.reject(new Error("view lookup down"));
    await tick();
    h.gates.access.reject(failure);
    await failed;
    assert.deepEqual(h.effects, []);
  });

  test(`${operation.name} answers 404 without writing when an allowed board has no views`, async () => {
    const h = harness(operation);
    const missing = assert.rejects(h.run(), (error) => {
      assert.ok(error instanceof h.ViewOrderError);
      assert.equal(error.status, 404);
      assert.equal(error.message, "This board does not have views configured");
      return true;
    });
    h.gates.access.resolve({ id: 15 });
    h.gates.view.resolve(null);
    await missing;
    assert.deepEqual(h.effects, []);
  });
}
