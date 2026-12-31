const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const current = { id: 20, title: "Now", contentHtml: "<p>Now</p>", contentText: "Now", version: 4, archived: false };
const older = { id: 9, title: "Then", contentHtml: "<p>Then</p>", contentText: "Then", version: 2, note: "Unused" };

function pageHarness() {
  const creates = [];
  const versionReads = [];
  const updates = [];
  const tx = {
    $queryRaw: async () => [{ id: current.id }],
    page: {
      findUnique: async () => current,
      update: async (query) => {
        updates.push(query);
        return { ...current, version: 5 };
      },
      updateManyAndReturn: async (query) => {
        updates.push(query);
        return [{ ...current, version: 5 }];
      },
    },
    docVersion: {
      findFirst: async (query) => {
        versionReads.push(query);
        return Object.fromEntries(Object.keys(query.select).map((key) => [key, older[key]]));
      },
      create: async (query) => {
        creates.push(query);
        return { id: 10 };
      },
    },
  };
  const service = loadModule("src/utils/controllers/pages/pageService.ts", {
    "@/lib/prisma": { default: { $transaction: async (work) => work(tx) } },
    "@/utils/controllers/projects/getAllIncludes": {},
    "@/utils/controllers/turbopuffer/turbopufferHelper": {
      convertToPlain: (html) => html,
      upsertPageToTurbopuffer: async () => {},
      deletePageFromTurbopuffer: async () => {},
    },
    "@/utils/helperFunctions/markdownToHtml": { markdownToHtml: (content) => content },
    "@/utils/helperFunctions/sanitizeRichHtml": { sanitizeRichHtml: (html) => html },
  });
  return { service, creates, versionReads, updates };
}

const operations = {
  updatePage: (service) => service.updatePage({ id: 20, title: "Next", userId: 7 }),
  restorePageVersion: (service) => service.restorePageVersion({ pageId: 20, versionId: 9, userId: 7 }),
  archivePage: (service) => service.archivePage({ id: 20, userId: 7 }),
};

for (const [name, run] of Object.entries(operations)) {
  test(`${name} stores the full snapshot and returns only its id`, async () => {
    const { service, creates } = pageHarness();
    const page = await run(service);

    assert.equal(page.version, 5);
    assert.equal(creates.length, 1);
    assert.deepEqual(creates[0].select, { id: true });
    assert.equal(creates[0].data.contentHtml, "<p>Now</p>");
    assert.equal(creates[0].data.contentText, "Now");
    assert.equal(creates[0].data.version, 4);
  });
}

test("restorePageVersion restores from only the version fields it reads", async () => {
  const { service, creates, versionReads, updates } = pageHarness();
  await operations.restorePageVersion(service);

  assert.equal(versionReads.length, 1);
  assert.deepEqual(versionReads[0].where, { id: 9, entityType: "page", entityId: 20 });
  assert.deepEqual(versionReads[0].select, { version: true, title: true, contentHtml: true, contentText: true });
  assert.equal(creates[0].data.note, "Restored from page version 2");
  assert.equal(updates[0].data.title, "Then");
  assert.equal(updates[0].data.contentHtml, "<p>Then</p>");
  assert.equal(updates[0].data.contentText, "Then");
});
