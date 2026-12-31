const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

function gate(parties) {
  let arrived = 0;
  let open;
  const opened = new Promise((resolve) => { open = resolve; });
  return () => {
    arrived += 1;
    if (arrived === parties) open();
    return opened;
  };
}

async function rename(prisma) {
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args);
  try {
    const { handleGithubLifecycleWebhook } = loadModule("src/lib/github/boardRepositoryRouting.ts", {
      "@/lib/prisma": { __esModule: true, default: prisma },
      "./boardConnections": { githubRepositoryId: (value) => String(value), resolveBoardGithubRepository: () => null },
    });
    const result = await handleGithubLifecycleWebhook("repository", {
      action: "renamed",
      repository: { id: 123, full_name: "Owner/Renamed", fork: false },
    });
    return { result, warnings };
  } finally {
    console.warn = originalWarn;
  }
}

test("repository rename overlaps the mapping write with one bulk pull request update", { timeout: 5000 }, async () => {
  const arrive = gate(2);
  const bulkValues = [];
  const { result, warnings } = await rename({
    $executeRaw: async (_strings, ...values) => { bulkValues.push(values); await arrive(); return 7; },
    boardGithubRepository: { updateMany: async () => { await arrive(); return { count: 2 }; } },
    taskPullRequest: {
      findMany: async () => assert.fail("bulk update must not read pull requests"),
      update: async () => assert.fail("bulk update must not write pull requests one by one"),
    },
  });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { success: true, repositoryId: "123", updatedRepositories: 2, updatedPullRequests: 7 });
  assert.equal(bulkValues.length, 1);
  assert.deepEqual(new Set(bulkValues[0]), new Set(["owner", "renamed", "123"]));
  assert.equal(warnings.length, 0);
});

test("a failed bulk update falls back to single updates and keeps partial progress", async () => {
  const updated = [];
  let mappingWrites = 0;
  const { result, warnings } = await rename({
    $executeRaw: async () => { throw new Error("unique constraint"); },
    boardGithubRepository: { updateMany: async () => { mappingWrites += 1; return { count: 1 }; } },
    taskPullRequest: {
      findMany: async () => [{ id: "a", number: 11 }, { id: "b", number: 22 }],
      update: async ({ where, data }) => {
        if (where.id === "b") throw new Error("unique constraint");
        updated.push({ id: where.id, ...data });
      },
    },
  });
  assert.deepEqual(result.body, { success: true, repositoryId: "123", updatedRepositories: 1, updatedPullRequests: 1 });
  assert.deepEqual(updated, [{
    id: "a", repositoryOwner: "owner", repositoryName: "renamed", url: "https://github.com/owner/renamed/pull/11",
  }]);
  assert.equal(mappingWrites, 1);
  assert.equal(warnings.length, 2);
});

test("without raw SQL support the mapping write overlaps the pull request read", { timeout: 5000 }, async () => {
  const arrive = gate(2);
  const { result, warnings } = await rename({
    boardGithubRepository: { updateMany: async () => { await arrive(); return { count: 1 }; } },
    taskPullRequest: {
      findMany: async () => { await arrive(); return [{ id: "a", number: 11 }]; },
      update: async () => ({}),
    },
  });
  assert.deepEqual(result.body, { success: true, repositoryId: "123", updatedRepositories: 1, updatedPullRequests: 1 });
  assert.equal(warnings.length, 0);
});
