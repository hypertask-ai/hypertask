const assert = require("node:assert/strict");
const test = require("node:test");
const { setImmediate: nextTurn } = require("node:timers/promises");
const { loadModule } = require("./helpers/loadModule.cjs");

const current = { id: 20, title: "Now", contentHtml: "<p>Now</p>", contentText: "Now", version: 4, archived: false };
const older = { id: 9, title: "Then", contentHtml: "<p>Then</p>", contentText: "Then", version: 2 };

function pageHarness() {
  const started = [];
  const queued = [];
  const snapshot = Promise.withResolvers();
  const update = Promise.withResolvers();
  const tx = {
    $queryRaw: async () => [{ id: current.id }],
    page: {
      findUnique: async () => current,
      update: (query) => {
        started.push({ write: "update", ...query });
        return update.promise;
      },
    },
    docVersion: {
      findFirst: async () => older,
      create: (query) => {
        started.push({ write: "snapshot", ...query });
        return snapshot.promise;
      },
    },
  };
  const service = loadModule("src/utils/controllers/pages/pageService.ts", {
    "@/lib/prisma": { default: { $transaction: async (work) => work(tx) } },
    "@/utils/controllers/projects/getAllIncludes": {},
    "@/utils/controllers/turbopuffer/turbopufferHelper": {
      convertToPlain: (html) => html,
      upsertPageToTurbopuffer: async (id) => queued.push(["upsert", id]),
      deletePageFromTurbopuffer: async (id) => queued.push(["delete", id]),
    },
    "@/utils/helperFunctions/markdownToHtml": { markdownToHtml: (content) => content },
    "@/utils/helperFunctions/sanitizeRichHtml": { sanitizeRichHtml: (html) => html },
  });
  return { service, started, queued, snapshot, update };
}

const operations = [
  {
    name: "restorePageVersion",
    run: (service) => service.restorePageVersion({ pageId: 20, versionId: 9, userId: 7 }),
    note: "Restored from page version 2",
    changes: { title: "Then", contentHtml: "<p>Then</p>", contentText: "Then" },
    queue: "upsert",
  },
  {
    name: "archivePage",
    run: (service) => service.archivePage({ id: 20, userId: 7 }),
    note: "Archived page",
    changes: { archived: true },
    queue: "delete",
  },
];

for (const { name, run, note, changes, queue } of operations) {
  test(`${name} starts the snapshot and the update together, then queues page ${queue}`, async () => {
    const { service, started, queued, snapshot, update } = pageHarness();
    const pending = run(service);
    await nextTurn();

    assert.deepEqual(started.map(({ write }) => write), ["snapshot", "update"]);
    const [created, updated] = started;
    assert.equal(created.data.entityId, 20);
    assert.equal(created.data.version, 4);
    assert.equal(created.data.contentHtml, "<p>Now</p>");
    assert.equal(created.data.note, note);
    assert.deepEqual(updated.where, { id: 20 });
    const { updatedAt, ...data } = updated.data;
    assert.ok(updatedAt instanceof Date);
    assert.deepEqual(data, { ...changes, version: { increment: 1 } });
    assert.deepEqual(queued, []);

    const saved = { ...current, ...changes, version: 5 };
    update.resolve(saved);
    snapshot.resolve({ id: 10 });
    assert.deepEqual(await pending, saved);
    assert.deepEqual(queued, [[queue, 20]]);
  });

  test(`${name} reports the snapshot error when both writes fail`, async () => {
    const { service, queued, snapshot, update } = pageHarness();
    const rejected = assert.rejects(run(service), /snapshot failed/);
    await nextTurn();
    update.reject(new Error("update failed"));
    await nextTurn();
    snapshot.reject(new Error("snapshot failed"));
    await rejected;
    assert.deepEqual(queued, []);
  });

  test(`${name} reports the update error when only the update fails`, async () => {
    const { service, queued, snapshot, update } = pageHarness();
    const rejected = assert.rejects(run(service), /update failed/);
    await nextTurn();
    snapshot.resolve({ id: 10 });
    update.reject(new Error("update failed"));
    await rejected;
    assert.deepEqual(queued, []);
  });
}
