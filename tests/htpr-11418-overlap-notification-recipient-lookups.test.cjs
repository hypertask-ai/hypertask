const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const TASK_ID = 91;
const PROJECT_ID = 15;
const SENDER_ID = 6;
const OWNER_ID = 1;

const rows = (userIds) => userIds.map((userId) => ({ userId }));

function setup({ assignees = [], followers = [], taskMuted = [], projectMuted = [] } = {}) {
  const calls = [];
  const read = (name, load) => ({
    findMany: async (query) => {
      calls.push([name, query]);
      return load();
    },
  });
  const prisma = {
    assignees: read("assignees", async () => rows(await assignees)),
    follower: read("follower", async () => rows(await followers)),
    taskMute: read("taskMute", () => rows(taskMuted)),
    projectMute: read("projectMute", () => rows(projectMuted)),
  };
  const { default: recipients } = loadModule("src/utils/controllers/notifications/IdsToSendNotificationsTo.ts", {
    "@/lib/prisma": { default: prisma },
  });
  const run = ({ ownerId = OWNER_ID, fromAgentId } = {}) =>
    recipients(TASK_ID, SENDER_ID, ownerId, PROJECT_ID, fromAgentId);
  return { calls, run };
}

const names = (calls) => calls.map(([name]) => name);

for (const firstToResolve of ["assignees", "followers"]) {
  test(`both lookups start before either resolves and keep their order when ${firstToResolve} resolve first`, async () => {
    const assignees = Promise.withResolvers();
    const followers = Promise.withResolvers();
    const { calls, run } = setup({ assignees: assignees.promise, followers: followers.promise });
    const pending = run();
    await new Promise(setImmediate);
    const startedBeforeRelease = names(calls);
    const release = [() => assignees.resolve([2]), () => followers.resolve([3])];
    if (firstToResolve === "followers") release.reverse();
    release[0]();
    await new Promise(setImmediate);
    const startedAfterFirst = names(calls);
    release[1]();
    assert.deepEqual(await pending, [OWNER_ID, 2, 3]);
    assert.deepEqual(startedBeforeRelease, ["assignees", "follower"]);
    assert.deepEqual(startedAfterFirst, ["assignees", "follower"]);
  });
}

for (const [sender, fromAgentId, senderFilter] of [
  ["a person", undefined, { userId: { not: SENDER_ID } }],
  ["a null agent id", null, { userId: { not: SENDER_ID } }],
  ["an empty agent id", "", { userId: { not: SENDER_ID } }],
  ["an agent", "agent-1", {}],
]) {
  test(`both lookups read only user ids with the exact filters for ${sender}`, async () => {
    const { calls, run } = setup();
    await run({ fromAgentId });
    const query = {
      where: {
        taskId: TASK_ID,
        ...senderFilter,
        task: { status: { not: "Deleted" } },
        agentId: null,
      },
      select: { userId: true },
    };
    assert.deepEqual(calls.slice(0, 2), [["assignees", query], ["follower", query]]);
  });
}

test("duplicate and missing user ids collapse to unique recipients in owner, assignee, follower order", async () => {
  const { calls, run } = setup({ assignees: [3, OWNER_ID, null], followers: [2, 3, null, 2] });
  assert.deepEqual(await run(), [OWNER_ID, 3, 2]);
  assert.deepEqual(calls.slice(2), [
    ["taskMute", { where: { taskId: TASK_ID, userId: { in: [OWNER_ID, 3, 2] } }, select: { userId: true } }],
    ["projectMute", { where: { projectId: PROJECT_ID, userId: { in: [OWNER_ID, 3, 2] } }, select: { userId: true } }],
  ]);
});

test("no recipients returns empty without reading mutes", async () => {
  const { calls, run } = setup();
  assert.deepEqual(await run({ ownerId: SENDER_ID }), []);
  assert.deepEqual(names(calls), ["assignees", "follower"]);
});

test("an owner whose agent acted stays a recipient", async () => {
  const { run } = setup();
  assert.deepEqual(await run({ ownerId: SENDER_ID, fromAgentId: "agent-1" }), [SENDER_ID]);
});

test("task and project mutes both remove recipients", async () => {
  const { run } = setup({ assignees: [2, 3], followers: [4, 5], taskMuted: [2, 5], projectMuted: [OWNER_ID, 5] });
  assert.deepEqual(await run(), [3, 4]);
});

test("a failed lookup rejects without reading mutes", async () => {
  const followers = Promise.withResolvers();
  const { calls, run } = setup({ assignees: [2], followers: followers.promise });
  const pending = run();
  followers.reject(new Error("database unavailable"));
  await assert.rejects(pending, /database unavailable/);
  assert.deepEqual(names(calls), ["assignees", "follower"]);
});
