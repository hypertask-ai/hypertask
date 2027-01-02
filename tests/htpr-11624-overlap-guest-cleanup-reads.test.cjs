const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const USER_ID = 42;
const PROJECT_ID = 7;
const TEAM_ID = 9;

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

function loadCleanup(overrides) {
  const calls = [];
  const model = (name) =>
    new Proxy(
      {},
      {
        get: (_target, method) => async (args) => {
          const call = `${name}.${String(method)}`;
          calls.push({ call, args });
          if (overrides[call]) return overrides[call](args);
          return method === "findMany" ? [] : {};
        },
      },
    );
  const prisma = new Proxy({}, { get: (_target, name) => model(String(name)) });
  const cleanup = loadModule("src/lib/demo/cleanupGuest.ts", {
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@/lib/googleCalendar/connection": { googleCalendarDisconnectData: () => ({}) },
    "@/utils/controllers/turbopuffer/turbopufferHelper": { deletePageFromTurbopuffer: async () => {} },
  });
  return { cleanup, calls, names: () => calls.map(({ call }) => call) };
}

test("guest cleanup starts both id lookups together, only after the guest check", async () => {
  const guest = deferred();
  const projects = deferred();
  const teams = deferred();
  const { cleanup, calls, names } = loadCleanup({
    "user.findUnique": () => guest.promise,
    "project.findMany": () => projects.promise,
    "team.findMany": () => teams.promise,
    "project.findUnique": () => ({ owner: { uid: "guest_test" } }),
  });

  const run = cleanup.deleteGuestCascade(USER_ID);
  await settle();
  assert.deepEqual(names(), ["user.findUnique"]);

  guest.resolve({ uid: "guest_test" });
  await settle();
  assert.deepEqual(names().sort(), ["project.findMany", "team.findMany", "user.findUnique"]);

  teams.resolve([{ id: TEAM_ID }]);
  await settle();
  assert.equal(calls.length, 3);

  projects.resolve([{ id: PROJECT_ID }]);
  await run;

  const argsOf = (call) => calls.filter((entry) => entry.call === call).map(({ args }) => args);
  assert.deepEqual(argsOf("project.deleteMany"), [{ where: { id: PROJECT_ID } }]);
  assert.deepEqual(argsOf("team.deleteMany"), [{ where: { id: { in: [TEAM_ID] } } }]);
  assert.equal(names().at(-1), "user.delete");
});

for (const [label, user] of [
  ["a regular user", { uid: "regular_user" }],
  ["a user without a uid", { uid: null }],
  ["a missing user", null],
]) {
  test(`guest cleanup refuses ${label} before any id lookup`, async () => {
    const { cleanup, names } = loadCleanup({ "user.findUnique": () => user });
    await assert.rejects(cleanup.deleteGuestCascade(USER_ID), /refusing to cascade-delete non-guest user 42/);
    assert.deepEqual(names(), ["user.findUnique"]);
  });
}
