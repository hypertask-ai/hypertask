const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const reads = [];
const board = { id: 15, section: [], project_view: [] };
const loaded = loadModule("src/utils/controllers/projects/getFirst.ts", {
  "@/lib/prisma": {
    __esModule: true,
    default: {
      user: { findUnique: async () => ({ id: 6 }) },
      project: { findFirst: async (args) => { reads.push(args); return board; } },
    },
  },
  "@/utils/helperFunctions/Views/BoardFilterSanitizer": { sanitizeProjectBoardFilters: (project) => project },
  "@/lib/savedViews/boardDefaultSubtasks": { boardDefaultShowsSubtasks: async () => false },
  "@/utils/controllers/projects/getAllIncludes": {
    projectContentAccessWhere: (userId) => ({ ownerId: userId }),
    getProjectWhere: (userId) => ({ ownerId: userId, teamId: { not: null } }),
  },
  "./getAll": { getProjectViewInclude: () => true },
});
const getFirst = typeof loaded === "function" ? loaded : loaded.default;

test.beforeEach(() => { reads.length = 0; });

test("YPER4-388: getFirst returns the first board without loading its tasks", async () => {
  const response = await getFirst(6);
  assert.equal(response.status, 200);
  assert.equal(response.json.id, 15);
  assert.ok(reads.length >= 1, "positive control: the board read ran");
  for (const args of reads) {
    assert.equal(args.include.tasks, undefined, "getFirst must not include every task row");
    assert.equal(args.include.section, true);
  }
});

test("YPER4-388: board archive, delete and leave keep their live task list", async () => {
  await getFirst(6, { withTasks: true });
  assert.ok(reads.length >= 1);
  for (const args of reads) assert.deepEqual(args.include.tasks, { where: { status: { not: "Deleted" } } });
});
