const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const past = new Date("2020-01-01T00:00:00Z");
const row = (id, userId, createdAt, extra = {}) => ({
  id, userId, createdAt, taskId: 42, expired: false, expiredAt: null, shareType: "Anyone", ...extra,
});

function matches(candidate, where) {
  return Object.entries(where).every(([key, value]) => {
    if (key === "OR") return value.some((arm) => matches(candidate, arm));
    if (value && typeof value === "object") return candidate[key] !== null && candidate[key] > value.gt;
    return candidate[key] === value;
  });
}

async function read(rows, status = "Normal") {
  let queries = 0;
  const prisma = {
    task: {
      findFirst: async () => ({ id: 42, ticketNumber: "HTPR-42", status, projectId: 15, project: { status: "Normal" } }),
    },
    taskSharing: {
      findFirst: async () => assert.fail("readTaskShare must not look shares up one at a time"),
      findMany: async ({ where, orderBy }) => {
        queries += 1;
        assert.deepEqual(orderBy, { createdAt: "desc" });
        return rows.filter((candidate) => matches(candidate, where)).sort((a, b) => b.createdAt - a.createdAt);
      },
    },
  };
  const { readTaskShare } = loadModule("src/lib/tasks/taskSharing.ts", {
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
  });
  const result = await readTaskShare({ taskId: 42, currentUser: { id: 7 } });
  assert.equal(result.status, 200);
  assert.equal(queries, 1);
  const { isPublic, link, shareType } = result.body;
  return { isPublic, share: link && new URL(link).searchParams.get("id"), shareType };
}

test("the caller's newest live link wins over a newer live link from someone else", async () => {
  const result = await read([row("mine-old", 7, 1), row("theirs", 8, 3), row("mine-new", 7, 2)]);
  assert.deepEqual(result, { isPublic: true, share: "mine-new", shareType: "Anyone" });
});

test("someone else's live link wins over the caller's newer expired links", async () => {
  const result = await read([
    row("theirs", 8, 1),
    row("mine-flagged", 7, 2, { expired: true }),
    row("mine-lapsed", 7, 3, { expiredAt: past }),
  ]);
  assert.deepEqual(result, { isPublic: true, share: "theirs", shareType: "Anyone" });
});

test("the caller's newest expired link is returned as not public", async () => {
  const result = await read([row("mine-old", 7, 1, { expired: true }), row("mine-new", 7, 2, { expiredAt: past })]);
  assert.deepEqual(result, { isPublic: false, share: "mine-new", shareType: "Anyone" });
});

test("a link stops being live at the exact moment it expires", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const result = await read([row("mine", 7, 1, { expiredAt: new Date(1_800_000_000_000) })]);
  assert.deepEqual(result, { isPublic: false, share: "mine", shareType: "Anyone" });
});

test("no link, or only someone else's expired link, returns nothing", async () => {
  const empty = { isPublic: false, share: null, shareType: null };
  assert.deepEqual(await read([]), empty);
  assert.deepEqual(await read([row("theirs", 8, 1, { expired: true })]), empty);
});

test("a deleted ticket keeps its link but is not public", async () => {
  const result = await read([row("mine", 7, 1)], "Deleted");
  assert.deepEqual(result, { isPublic: false, share: "mine", shareType: "Anyone" });
});
