const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

function harness({ user = { id: 2 }, project = { id: 3, ownerId: 99 }, admin = true, held = false } = {}) {
  const started = [];
  const calls = {};
  const deleted = [];
  const pending = [];
  const read = (name, value) => async (args) => {
    started.push(name);
    calls[name] = args;
    if (held) await new Promise((resolve) => pending.push(resolve));
    return value;
  };
  const prisma = {
    user: { findUnique: read("user", user) },
    project: { findUnique: read("project", project) },
    member: {
      findFirst: read("human", { id: 42 }),
      findMany: read("agents", [{ id: 50 }, { id: 51 }]),
      delete: async ({ where }) => {
        deleted.push(where.id);
        return where;
      },
    },
  };
  const remove = loadModule("src/utils/controllers/projects/removeMember.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/subscription": {},
    "./isProjectAdmin": { default: async () => admin },
  }).default;
  const release = () => pending.splice(0).forEach((resolve) => resolve());
  return { remove, started, calls, deleted, release };
}

test("user and board lookups overlap, then human and agent rows overlap, with narrow selects", async () => {
  const { remove, started, calls, deleted, release } = harness({ held: true });
  const result = remove(2, 3, 1);

  await nextTurn();
  assert.deepEqual(started, ["user", "project"]);
  release();
  await nextTurn();
  assert.deepEqual(started, ["user", "project", "human", "agents"]);
  assert.deepEqual(deleted, []);
  release();

  assert.deepEqual(await result, { status: 200, json: ["Success"] });
  assert.deepEqual(calls, {
    user: { where: { id: 2 }, select: { id: true } },
    project: { where: { id: 3 }, select: { id: true, ownerId: true } },
    human: { where: { userId: 2, projectId: 3, agentId: null }, select: { id: true } },
    agents: { where: { userId: 2, projectId: 3, agentId: { not: null } }, select: { id: true } },
  });
});

test("agent rows are deleted before the human row", async () => {
  const { remove, deleted } = harness();
  assert.equal((await remove(2, 3, 1)).status, 200);
  assert.deepEqual(deleted, [50, 51, 42]);
});

for (const [name, options, message] of [
  ["a missing user wins over a missing board", { user: null, project: null }, "User not found"],
  ["a missing user wins over an owner match", { user: null, project: { id: 3, ownerId: 2 } }, "User not found"],
  ["a missing board is rejected", { project: null }, "Project not valid"],
  ["the board owner is rejected", { project: { id: 3, ownerId: 2 } }, "Cannot remove project owner"],
]) test(`${name} before any member read`, async () => {
  const { remove, started, deleted } = harness(options);
  assert.deepEqual(await remove(2, 3, 1), { status: 400, json: { message } });
  assert.deepEqual(started, ["user", "project"]);
  assert.deepEqual(deleted, []);
});

test("a non-admin is rejected before any lookup", async () => {
  const { remove, started, deleted } = harness({ admin: false });
  assert.equal((await remove(2, 3, 1)).status, 401);
  assert.deepEqual(started, []);
  assert.deepEqual(deleted, []);
});
