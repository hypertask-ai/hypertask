const assert = require("node:assert/strict");
const test = require("node:test");
const { stubFlags } = require("./helpers/flags.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");

const notes = { id: 4, publicId: "page-4", title: "Launch notes", updatedAt: null };

function ticketReader({ enabled = true, findMany }) {
  return loadModule("src/utils/controllers/taskDetail/linkedPages.ts", {
    "@/lib/flags": stubFlags({ "htpr-10932-pages-with-ticket": enabled }),
    "@/lib/prisma": { default: { pageTaskLink: { findMany } } },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: (userId) => ({ teamId: { not: null }, OR: [{ ownerId: userId }] }) },
  }).linkedPages;
}

test("a ticket only brings pages its reader can open", async () => {
  let asked;
  const read = ticketReader({ findMany: async (query) => { asked = query.where; return [{ page: notes }]; } });
  assert.deepEqual(await read({ uniqueIndex: 7 }, 6), [{ page: notes }]);
  assert.deepEqual(asked, {
    removedAt: null,
    task: { uniqueIndex: 7 },
    page: { archived: false, project: { status: "Normal", teamId: { not: null }, OR: [{ ownerId: 6 }] } },
  });
});

test("a ticket still opens when its pages cannot be read or the switch is off", async () => {
  const failing = async () => { throw new Error("database busy"); };
  assert.equal(await ticketReader({ findMany: failing })({ uniqueIndex: 7 }, 6), undefined);
  assert.equal(await ticketReader({ enabled: false, findMany: failing })({ uniqueIndex: 7 }, 6), undefined);
});
