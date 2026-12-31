const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const settle = () => new Promise((resolve) => setImmediate(resolve));

function harness() {
  const started = [];
  const queries = {};
  const gates = {};
  const gated = (name) => (args) => {
    started.push(name);
    queries[name] = args;
    return new Promise((resolve) => { gates[name] = resolve; });
  };
  const { POST } = loadModule("src/lib/api/task-writes/description-reaction.ts", {
    "./route": { taskWriteRoute: ({ operation }) => operation },
    "@/lib/prisma": { default: {
      description: { findFirst: gated("description") },
      reaction: { findMany: gated("existing"), create: gated("create") },
      subscribedDevices: { findMany: async () => [] },
    } },
    "@/utils/controllers/FCM": { sendDataNewCommentFCM: () => { started.push("push"); } },
    "@/utils/controllers/notifications/creation-service/check-reminder_create-notification": { default: gated("notification") },
    "@/utils/controllers/tasks/getTask": { getReactionsByDescriptionId: gated("reactions") },
    "@/utils/controllers/tasks/assertTaskAccess": { userCanAccessTaskContent: gated("access") },
  });
  const pending = POST({ taskId: 7, descriptionId: "desc", unified: "1f44d", emoji: "👍", names: ["thumbs up"] }, { userId: 42 });
  const release = async (values) => {
    for (const [name, value] of Object.entries(values)) gates[name](value);
    await settle();
  };
  return { started, queries, release, pending };
}

const createdReaction = {
  id: 3, userId: 42, taskId: 7, emoji: "👍", user: { displayName: "Ada" },
  description: { creatorId: 6, content: "<p>Note</p>" },
  task: { projectId: 15, uniqueIndex: 9, userId: 6, title: "Fix invoice" },
};

test("the description and existing reaction reads overlap only after access passes", async () => {
  const h = harness();
  await settle();
  assert.deepEqual(h.started, ["access"]);
  await h.release({ access: true });
  assert.deepEqual(h.started, ["access", "description", "existing"]);
  assert.deepEqual(h.queries.existing, {
    where: { unified: "1f44d", descriptionId: "desc", userId: 42 },
    select: { id: true },
  });
  await h.release({ description: null, existing: [] });
  assert.equal((await h.pending).status, 404);
  assert.deepEqual(h.started, ["access", "description", "existing"]);
});

test("a denied user triggers no description or reaction read", async () => {
  const h = harness();
  await h.release({ access: false });
  assert.equal((await h.pending).status, 403);
  assert.deepEqual(h.started, ["access"]);
});

test("the notification and returned reactions overlap after a narrow create", async () => {
  const h = harness();
  await h.release({ access: true });
  await h.release({ description: { id: "desc" }, existing: [] });
  assert.equal(h.started.at(-1), "create");
  assert.equal(h.queries.create.relationLoadStrategy, "join");
  assert.equal(h.queries.create.include, undefined);
  assert.deepEqual(h.queries.create.select, {
    id: true,
    userId: true,
    taskId: true,
    emoji: true,
    user: { select: { displayName: true } },
    description: { select: { creatorId: true, content: true } },
    task: { select: { projectId: true, uniqueIndex: true, userId: true, title: true } },
  });
  await h.release({ create: createdReaction });
  assert.deepEqual(h.started.slice(-2).sort(), ["notification", "reactions"]);
  await h.release({ notification: { id: 1 }, reactions: [{ id: 3 }] });
  const response = await h.pending;
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), [{ id: 3 }]);
  assert.equal(h.started.at(-1), "push");
});
