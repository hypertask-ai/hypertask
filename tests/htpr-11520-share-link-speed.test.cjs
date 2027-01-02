const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const shareSelect = { id: true, shareType: true };

function harness({ project = { id: 15 }, task = { id: 7 }, links = [], shared = { id: "share-1" }, gate } = {}) {
  const calls = [];
  const record = (name, result) => async (args) => {
    calls.push({ name, args });
    if (name.endsWith("access")) await gate;
    return result;
  };
  const { default: handler } = loadModule("src/pages/api/share/createShareLink.ts", {
    "@prisma/client": {},
    "@/lib/agents/publicAgent": { redactAgentIdentitiesForPublicShare: (value) => value },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 42 }) },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: (userId) => ({ ownerId: userId }) },
    "@/lib/prisma": { default: {
      project: { findFirst: record("project access", project) },
      task: { findFirst: record("task access", task) },
      taskSharing: {
        findMany: record("find links", links),
        create: record("create link", { id: "share-new", shareType: "Anyone" }),
        findFirst: record("find share", shared),
        update: record("update share", {}),
      },
    } },
  });
  const send = async (method, body) => {
    const res = {
      status(code) { this.statusCode = code; return this; },
      json(value) { this.body = value; return this; },
    };
    await handler({ headers: {}, method, body }, res);
    return res;
  };
  const names = () => calls.map((call) => call.name);
  const argsOf = (name) => calls.find((call) => call.name === name)?.args;
  return { argsOf, names, send };
}

const target = { taskId: 7, projectId: 15 };

test("the project and task access reads overlap before any share read", async () => {
  let release;
  const h = harness({ gate: new Promise((resolve) => { release = resolve; }) });
  const pending = h.send("POST", target);
  await new Promise(setImmediate);
  const started = h.names();
  release();
  assert.equal((await pending).statusCode, 200);
  assert.deepEqual(started, ["project access", "task access"]);
  assert.deepEqual(h.argsOf("project access").where, { id: 15, status: "Normal", ownerId: 42 });
  assert.deepEqual(h.argsOf("task access").where, { id: 7, projectId: 15, project: { ownerId: 42 } });
});

for (const [name, denied] of [["project", { project: null }], ["task", { task: null }]]) {
  test(`a denied ${name} answers 404 without touching share links`, async () => {
    const h = harness(denied);
    assert.equal((await h.send("POST", target)).statusCode, 404);
    assert.deepEqual(h.names(), ["project access", "task access"]);
  });
}

test("an existing link is reused from one narrow row", async () => {
  const h = harness({ links: [{ id: "share-1", shareType: "Private" }] });
  const { body } = await h.send("POST", target);
  assert.equal(body.data.id, "share-1");
  assert.equal(body.data.type, "Private");
  assert.deepEqual(h.argsOf("find links"), {
    where: { userId: 42, taskId: 7, projectId: 15 }, select: shareSelect, take: 1,
  });
  assert.equal(h.argsOf("create link"), undefined);
});

test("a new link returns only its id and type", async () => {
  const h = harness();
  const { body } = await h.send("POST", target);
  assert.equal(body.data.id, "share-new");
  assert.equal(body.data.type, "Anyone");
  assert.deepEqual(h.argsOf("create link"), { data: { userId: 42, ...target }, select: shareSelect });
});

test("changing a share type checks access by id and refuses a missing link", async () => {
  const h = harness();
  const change = { shareId: "share-1", newType: "Private" };
  assert.equal((await h.send("PUT", change)).statusCode, 200);
  assert.deepEqual(h.argsOf("find share"), {
    where: { id: "share-1", task: { project: { ownerId: 42 } } }, select: { id: true },
  });
  assert.deepEqual(h.argsOf("update share"), {
    where: { id: "share-1" }, data: { shareType: "Private" }, select: { id: true },
  });
  const missing = harness({ shared: null });
  assert.equal((await missing.send("PUT", change)).statusCode, 404);
  assert.deepEqual(missing.names(), ["find share"]);
});
