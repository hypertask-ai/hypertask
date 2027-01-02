const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

function project(row, select) {
  if (!row || !select) return row;
  return Object.fromEntries(Object.keys(select).map((key) => [key, row[key]]));
}

test("single pull request link updates return only the id and keep the renamed link", async () => {
  const updates = [];
  const prisma = {
    boardGithubRepository: { updateMany: async () => ({ count: 1 }) },
    taskPullRequest: {
      findMany: async () => [{ id: "a", number: 11 }, { id: "b", number: 22 }],
      update: async (args) => {
        updates.push(args);
        return project({ id: args.where.id, ...args.data }, args.select);
      },
    },
  };
  const { handleGithubLifecycleWebhook } = loadModule("src/lib/github/boardRepositoryRouting.ts", {
    "@/lib/prisma": { default: prisma },
    "./boardConnections": { githubRepositoryId: String, resolveBoardGithubRepository: () => null },
  });

  const result = await handleGithubLifecycleWebhook("repository", {
    action: "renamed",
    repository: { id: 123, full_name: "Owner/Renamed", fork: false },
  });

  assert.deepEqual(result, {
    status: 200,
    body: { success: true, repositoryId: "123", updatedRepositories: 1, updatedPullRequests: 2 },
  });
  assert.deepEqual(updates, [["a", 11], ["b", 22]].map(([id, number]) => ({
    where: { id },
    data: {
      repositoryOwner: "owner",
      repositoryName: "renamed",
      url: `https://github.com/owner/renamed/pull/${number}`,
    },
    select: { id: true },
  })));
});

test("the search drift comment is created with its full text and returns only the id", async () => {
  const creates = [];
  const prisma = {
    task: { findFirst: async () => ({ id: 77 }) },
    comment: {
      findFirst: async () => null,
      create: async (args) => {
        creates.push(args);
        return project({ id: 5, ...args.data }, args.select);
      },
    },
  };
  const { postSearchIndexDriftCount } = loadModule("src/lib/search/runIndexDriftRepair.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/turbopuffer": { default: {}, turbopufferNamespaces: {} },
    "@/lib/search/indexDrift": {},
    "@/utils/controllers/turbopuffer/turbopufferHelper": {},
  });

  assert.equal(await postSearchIndexDriftCount(3, "2027-01-02"), true);
  assert.deepEqual(creates, [{
    data: {
      taskId: 77,
      text: "<p>Search index drift 3 on 2027-01-02</p>",
      commentText: "Search index drift 3 on 2027-01-02",
      agentDisplayName: "Hypertask",
    },
    select: { id: true },
  }]);
});

const currentPage = {
  id: 20, title: "Doc", contentHtml: "<p>Old</p>", contentText: "Old", version: 4, archived: false,
};

async function conflictingUpdate(freshPage) {
  const reads = [];
  const rows = [currentPage, freshPage];
  const tx = {
    $queryRaw: async () => [{ id: currentPage.id }],
    page: {
      findUnique: async (args) => {
        reads.push(args);
        return project(rows[reads.length - 1], args.select);
      },
      updateManyAndReturn: async () => [],
    },
    docVersion: { create: async () => ({ id: 10 }) },
  };
  const service = loadModule("src/utils/controllers/pages/pageService.ts", {
    "@/lib/prisma": { default: { $transaction: async (work) => work(tx) } },
    "@/utils/controllers/projects/getAllIncludes": {},
    "@/utils/controllers/turbopuffer/turbopufferHelper": {
      convertToPlain: (html) => html,
      upsertPageToTurbopuffer: async () => assert.fail("a conflicting update must not be indexed"),
      deletePageFromTurbopuffer: async () => assert.fail("a conflicting update must not be removed"),
    },
    "@/utils/helperFunctions/markdownToHtml": { markdownToHtml: (content) => content },
    "@/utils/helperFunctions/sanitizeRichHtml": { sanitizeRichHtml: (html) => html },
  });
  const error = await service.updatePage({ id: 20, title: "Mine", userId: 7 }).then(
    () => assert.fail("the update must conflict"),
    (reason) => reason,
  );
  assert.ok(error instanceof service.PageConflictError, String(error));
  return { error, reads };
}

test("a page conflict reloads only the version and content it reports", async () => {
  const { error, reads } = await conflictingUpdate({
    ...currentPage, contentHtml: "<p>Newer</p>", contentText: "Newer", version: 6,
  });

  assert.equal(error.currentVersion, 6);
  assert.deepEqual(error.currentContent, { html: "<p>Newer</p>", text: "Newer" });
  assert.equal(reads.length, 2);
  assert.deepEqual(reads[1], {
    where: { id: 20 },
    select: { version: true, contentHtml: true, contentText: true },
  });
});

test("a page conflict falls back to the locked row when the page is gone", async () => {
  const { error } = await conflictingUpdate(null);

  assert.equal(error.currentVersion, 4);
  assert.deepEqual(error.currentContent, { html: "<p>Old</p>", text: "Old" });
});
