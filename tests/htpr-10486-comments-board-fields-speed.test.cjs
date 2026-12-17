const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
const tick = () => new Promise((resolve) => setImmediate(resolve));

function commentsHarness({ withUserSetting, viewerSetting }) {
  const started = [];
  const gates = {
    comments: deferred(),
    lastRead: deferred(),
    activities: deferred(),
    setting: deferred(),
  };
  const settingCalls = [];
  const filterCalls = [];
  const prisma = {
    task: { findFirst: async () => ({ id: 9 }) },
  };
  if (withUserSetting) {
    prisma.userSetting = {
      findUnique: async (args) => {
        started.push("setting");
        settingCalls.push(args);
        return gates.setting.promise;
      },
    };
  }
  const loaded = loadModule("src/utils/controllers/comments/getByTask.ts", {
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
    "@/lib/agentRuns/service": {
      listTaskAgentRunActivities: async () => {
        started.push("activities");
        return gates.activities.promise;
      },
    },
    "@/utils/controllers/taskDetail/load": {
      fetchCommentsForTask: async () => {
        started.push("comments");
        return gates.comments.promise;
      },
    },
    "@/utils/controllers/tasks/markRead": {
      getTaskReadStateLastReadAt: async () => {
        started.push("lastRead");
        return gates.lastRead.promise;
      },
    },
    "./readReceipts": {
      filterCommentReadReceipts: async (comments, userId, shares) => {
        filterCalls.push({ comments, userId, shares });
        return comments;
      },
    },
  });
  return { loaded, started, gates, settingCalls, filterCalls, viewerSetting };
}

test("HTPR-10486: commentsGetByTask overlaps viewer receipt setting with comment loads", async () => {
  const harness = commentsHarness({ withUserSetting: true });
  const pending = harness.loaded.default(7, "9");
  await tick();
  await tick();
  assert.deepEqual([...harness.started].sort(), ["activities", "comments", "lastRead", "setting"]);
  harness.gates.comments.resolve([{ id: 1, seen: [7, 8] }]);
  harness.gates.lastRead.resolve(null);
  harness.gates.activities.resolve([]);
  harness.gates.setting.resolve({ shareReadReceipts: false });
  const result = await pending;
  assert.equal(result.status, 200);
  const filterCall = harness.filterCalls.at(-1);
  assert.equal(filterCall.userId, 7);
  assert.equal(filterCall.shares, false);
  assert.deepEqual(harness.settingCalls, [{
    where: { userId: 7 },
    select: { shareReadReceipts: true },
  }]);
});

test("HTPR-10486: commentsGetByTask passes undefined when userSetting is absent", async () => {
  const harness = commentsHarness({ withUserSetting: false });
  const pending = harness.loaded.default(7, "9");
  await tick();
  await tick();
  assert.deepEqual([...harness.started].sort(), ["activities", "comments", "lastRead"]);
  harness.gates.comments.resolve([]);
  harness.gates.lastRead.resolve(null);
  harness.gates.activities.resolve([]);
  const result = await pending;
  assert.equal(result.status, 200);
  assert.equal(harness.filterCalls.at(-1).shares, undefined);
});

function updateHarness() {
  const started = [];
  const calls = [];
  const gates = [deferred(), deferred()];
  const prisma = {
    project: {
      findFirst: async (args) => {
        const index = calls.length;
        calls.push(args);
        started.push(index);
        return gates[index].promise;
      },
    },
  };
  const loaded = loadModule("src/utils/controllers/projects/update.ts", {
    "@prisma/client": { SortingMode: {} },
    "@/lib/prisma": { default: prisma },
    "@/lib/projectPrefix": { normalizeProjectPrefix: (value) => value },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({ allowed: true }) },
    "../turbopuffer/turbopufferHelper": {
      upsertAllCommentsToTurbopuffer: async () => {},
      upsertTaskToTurbopuffer: async () => {},
    },
    "@vercel/functions": { waitUntil: () => {} },
  });
  return { loaded, started, calls, gates };
}

test("HTPR-10486: updateProject overlaps board existence and access reads and keeps 404 first", async () => {
  const empty = updateHarness();
  const missing = empty.loaded.default(15, "Renamed", undefined, undefined, { id: 7 }, null, null);
  await tick();
  await tick();
  assert.deepEqual(empty.started, [0, 1]);
  assert.equal(empty.calls.length, 2);
  empty.gates[0].resolve(null);
  empty.gates[1].resolve({ id: 15 });
  assert.deepEqual(await missing, { status: 404, json: { message: "Board not found" } });

  const forbidden = updateHarness();
  const denied = forbidden.loaded.default(15, "Renamed", undefined, undefined, { id: 7 }, null, null);
  await tick();
  await tick();
  assert.deepEqual(forbidden.started, [0, 1]);
  forbidden.gates[0].resolve({ id: 15, uniqueIdentifier: "HTPR" });
  forbidden.gates[1].resolve(null);
  assert.deepEqual(await denied, { status: 403, json: { message: "Not allowed to rename this board" } });
});

test("HTPR-10486: saveWriterCustomFieldValues starts all writes in parallel and swallows errors", async () => {
  const started = [];
  const gates = new Map([
    ["good", deferred()],
    ["bad", deferred()],
    ["other", deferred()],
  ]);
  const prisma = {
    customField: {
      findUnique: async (args) => {
        const fieldId = args.where.id;
        started.push(fieldId);
        return gates.get(fieldId).promise;
      },
    },
    customFieldValue: {
      upsert: async (args) => {
        const fieldId = args.where.fieldId_taskId.fieldId;
        if (fieldId === "bad") throw new Error("boom");
        return { ...args.create };
      },
    },
  };
  const originalError = console.error;
  const errors = [];
  console.error = (...args) => errors.push(args);
  try {
    const loaded = loadModule("src/utils/controllers/customFields/index.ts", {
      "@/lib/prisma": { default: prisma },
      "@prisma/client": { CustomFieldType: {} },
    });
    const pending = loaded.saveWriterCustomFieldValues(42, [
      { fieldId: "good", value: "one" },
      { fieldId: "bad", value: "two" },
      { fieldId: "other", value: "three" },
    ]);
    await tick();
    await tick();
    assert.deepEqual([...started].sort(), ["bad", "good", "other"]);
    for (const gate of gates.values()) gate.resolve({ type: "Text", options: [] });
    await pending;
    assert.equal(errors.length, 1);
    assert.match(errors[0][0], /custom field save failed/);
  } finally {
    console.error = originalError;
  }
});

test("HTPR-10486: deleteCustomField overlaps field lookup and value count", async () => {
  const started = [];
  const deletes = [];
  const fieldGate = deferred();
  const countGate = deferred();
  const tx = {
    customField: {
      findUnique: async () => {
        started.push("findUnique");
        return fieldGate.promise;
      },
      delete: async (args) => {
        deletes.push(args);
        return { id: "field-1" };
      },
    },
    customFieldValue: {
      count: async () => {
        started.push("count");
        return countGate.promise;
      },
    },
  };
  const loaded = loadModule("src/utils/controllers/customFields/index.ts", {
    "@/lib/prisma": { default: { $transaction: async (run) => run(tx) } },
    "@prisma/client": { CustomFieldType: {} },
  });
  const pending = loaded.deleteCustomField("field-1");
  await tick();
  await tick();
  assert.deepEqual([...started].sort(), ["count", "findUnique"]);
  fieldGate.resolve({ id: "field-1" });
  countGate.resolve(4);
  assert.deepEqual(await pending, { field: { id: "field-1" }, deletedValues: 4 });
  assert.deepEqual(deletes, [{ where: { id: "field-1" } }]);

  const missingStarted = [];
  let missingDeletes = 0;
  const missingTx = {
    customField: {
      findUnique: async () => {
        missingStarted.push("findUnique");
        return null;
      },
      delete: async () => {
        missingDeletes += 1;
      },
    },
    customFieldValue: {
      count: async () => {
        missingStarted.push("count");
        return 0;
      },
    },
  };
  const missingLoaded = loadModule("src/utils/controllers/customFields/index.ts", {
    "@/lib/prisma": { default: { $transaction: async (run) => run(missingTx) } },
    "@prisma/client": { CustomFieldType: {} },
  });
  assert.equal(await missingLoaded.deleteCustomField("field-2"), null);
  assert.deepEqual([...missingStarted].sort(), ["count", "findUnique"]);
  assert.equal(missingDeletes, 0);
});
