const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

function fixture({ user = { id: 2 }, project = { ownerId: 99 }, member = { id: 42 }, agents = [] } = {}) {
  const reads = [];
  const removed = [];
  let active = 0;
  let widest = 0;
  const read = (label, value) => async (args) => {
    reads.push([label, args]);
    active += 1;
    widest = Math.max(widest, active);
    await new Promise((resolve) => setImmediate(resolve));
    active -= 1;
    return value;
  };
  const prisma = {
    user: { findUnique: read("user", user) },
    project: { findUnique: read("project", project) },
    member: {
      findFirst: read("member", member),
      findMany: read("agents", agents),
      delete: async ({ where }) => {
        assert.equal(active, 0);
        removed.push(where.id);
      },
    },
  };
  const removeMember = loadModule("src/utils/controllers/projects/removeMember.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/subscription": {},
    "./isProjectAdmin": { default: async () => true },
  }).default;
  return { removeMember, reads, removed, widest: () => widest };
}

test("member removal overlaps each pair of reads and selects only the fields it uses", async () => {
  const fx = fixture({ agents: [{ id: 7 }, { id: 8 }] });

  assert.deepEqual(await fx.removeMember(2, 3, 1), { status: 200, json: ["Success"] });
  assert.equal(fx.widest(), 2);
  assert.deepEqual(fx.reads, [
    ["user", { where: { id: 2 }, select: { id: true } }],
    ["project", { where: { id: 3 }, select: { ownerId: true } }],
    ["member", { where: { userId: 2, projectId: 3, agentId: null }, select: { id: true } }],
    ["agents", { where: { userId: 2, projectId: 3, agentId: { not: null } }, select: { id: true } }],
  ]);
  assert.deepEqual(fx.removed, [7, 8, 42]);
});

for (const [label, options, message] of [
  ["a missing user is reported before a missing project", { user: null, project: null }, "User not found"],
  ["a missing project is reported", { project: null }, "Project not valid"],
  ["the project owner cannot be removed", { project: { ownerId: 2 } }, "Cannot remove project owner"],
]) test(label, async () => {
  const fx = fixture(options);

  assert.deepEqual(await fx.removeMember(2, 3, 1), { status: 400, json: { message } });
  assert.deepEqual(fx.reads.map(([name]) => name), ["user", "project"]);
  assert.deepEqual(fx.removed, []);
});

test("removing a member who is already gone succeeds without removing anything", async () => {
  const fx = fixture({ member: null });

  assert.deepEqual(await fx.removeMember(2, 3, 1), { status: 200, json: ["Success"] });
  assert.deepEqual(fx.removed, []);
});
