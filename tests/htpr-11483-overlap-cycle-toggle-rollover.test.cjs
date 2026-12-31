const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const NOW = new Date("2026-09-02T09:00:00Z");
const settle = () => new Promise((resolve) => setImmediate(resolve));
const day = (value) => new Date(`${value}T00:00:00Z`);
const cycle = (id, startDate, endDate) => ({
  id, number: id, projectId: 15, startDate: day(startDate), endDate: day(endDate), rolledOverAt: null,
});
const PAST = cycle(1, "2026-08-17", "2026-08-31");
const CURRENT = cycle(2, "2026-08-31", "2026-09-14");
const NEXT = cycle(3, "2026-09-14", "2026-09-28");

function harness() {
  const pending = [];
  const query = (name) => (args) =>
    new Promise((resolve, reject) => { pending.push({ name, args, resolve, reject }); });
  const db = {
    $executeRaw: async () => 0,
    $queryRaw: async () => [{ projectId: 15 }],
    project: { findUnique: query("project.findUnique"), update: query("project.update") },
    cycle: {
      findFirst: query("cycle.findFirst"),
      findMany: query("cycle.findMany"),
      findUnique: query("cycle.findUnique"),
      updateMany: query("cycle.updateMany"),
    },
    section: { findMany: query("section.findMany") },
    task: { updateMany: query("task.updateMany") },
  };
  db.$transaction = async (callback) => callback(db);
  const service = loadModule("src/lib/cycleService.ts", {
    "@/lib/prisma": { default: db },
    "@/lib/redis": { getRedis: async () => null },
    "@/lib/realtime/server": { broadcastBoardChange: async () => {} },
  });
  const start = (run) => {
    const state = { settled: false };
    state.promise = run(service).then(
      (value) => { Object.assign(state, { settled: true, value }); },
      (error) => { Object.assign(state, { settled: true, error }); },
    );
    return state;
  };
  const step = async (...outcomes) => {
    await settle();
    assert.deepEqual(pending.map(({ name }) => name).sort(), outcomes.map(([name]) => name).sort());
    const batch = pending.splice(0);
    for (const [name, value] of outcomes) {
      const call = batch.find((entry) => entry.name === name);
      if (value instanceof Error) call.reject(value);
      else call.resolve(value);
    }
    await settle();
    return Object.fromEntries(batch.map((entry) => [entry.name, entry]));
  };
  return { pending, start, step };
}

test("setProjectCyclesEnabled overlaps independent queries and keeps the board check first", async () => {
  const off = harness();
  const disabling = off.start((service) => service.setProjectCyclesEnabled(15, false, NOW));
  await off.step(["project.findUnique", { id: 15 }]);
  const offCalls = await off.step(["project.update", {}], ["cycle.findMany", [CURRENT, NEXT]]);
  assert.equal(offCalls["project.update"].args.data.cyclesEnabled, false);
  assert.deepEqual([disabling.value.enabled, disabling.value.current.id, disabling.value.next.id], [false, 2, 3]);

  const missingOff = harness();
  const disablingMissing = missingOff.start((service) => service.setProjectCyclesEnabled(15, false, NOW));
  await missingOff.step(["project.findUnique", null]);
  assert.equal(disablingMissing.error.message, "Board not found");
  assert.equal(missingOff.pending.length, 0);

  const missing = harness();
  const enablingMissing = missing.start((service) => service.setProjectCyclesEnabled(15, true, NOW));
  await missing.step(["project.findUnique", null], ["cycle.findFirst", new Error("cycle read failed")]);
  assert.equal(enablingMissing.error.message, "Board not found");

  const on = harness();
  const enabling = on.start((service) => service.setProjectCyclesEnabled(15, true, NOW));
  await on.step(["project.findUnique", { id: 15 }], ["cycle.findFirst", CURRENT]);
  await on.step(["cycle.findUnique", NEXT]);
  const onCalls = await on.step(["cycle.updateMany", { count: 1 }], ["project.update", {}]);
  assert.deepEqual(onCalls["cycle.updateMany"].args.where.endDate, { lte: CURRENT.startDate });
  assert.equal(onCalls["project.update"].args.data.cyclesEnabled, true);
  assert.deepEqual([enabling.value.enabled, enabling.value.current.id, enabling.value.next.id], [true, 2, 3]);
});

test("rollover overlaps its reads, skips disabled boards and drains siblings on rejection", async (t) => {
  const errors = t.mock.method(console, "error", () => {});
  const disabled = harness();
  const skipped = disabled.start((service) => service.sweepCycleRollovers(NOW));
  await disabled.step(["project.findUnique", { cyclesEnabled: false }], ["cycle.findFirst", PAST]);
  assert.equal(skipped.value, 0);
  assert.equal(disabled.pending.length, 0);

  const active = harness();
  const rolling = active.start((service) => service.sweepCycleRollovers(NOW));
  await active.step(["project.findUnique", { cyclesEnabled: true }], ["cycle.findFirst", PAST]);
  await active.step(["cycle.updateMany", { count: 1 }]);
  await active.step(["cycle.findUnique", CURRENT], ["section.findMany", [{ id: 20, section_title: "Done", isDone: true }]]);
  await active.step(["cycle.findUnique", NEXT]);
  const moved = await active.step(["task.updateMany", { count: 4 }]);
  assert.equal(moved["task.updateMany"].args.data.cycleId, CURRENT.id);
  assert.deepEqual(moved["task.updateMany"].args.where.section, { notIn: ["Done"] });
  assert.equal(rolling.value, 4);
  assert.equal(errors.mock.callCount(), 0);

  const failing = harness();
  const failure = new Error("section read failed");
  const draining = failing.start((service) => service.sweepCycleRollovers(NOW));
  await failing.step(["project.findUnique", { cyclesEnabled: true }], ["cycle.findFirst", PAST]);
  await failing.step(["cycle.updateMany", { count: 1 }]);
  await failing.step(["cycle.findUnique", CURRENT], ["section.findMany", failure]);
  assert.equal(draining.settled, false);
  await failing.step(["cycle.findUnique", NEXT]);
  assert.equal(draining.value, 0);
  assert.equal(failing.pending.length, 0);
  assert.equal(errors.mock.calls[0].arguments.at(-1), failure);
});
