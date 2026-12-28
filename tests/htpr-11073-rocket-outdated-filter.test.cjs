const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const manual = { title: "Welcome", content: "Written by hand" };
const digest = (version) => ({ title: `Digest v${version}`, digest: { version, ticketIds: [1] } });
const unversioned = { title: "Oldest digest", digest: { ticketIds: [1] } };

function loadPanel({ bodies, storedIds = [] }) {
  const stored = new Set(storedIds);
  const calls = { reads: 0, created: [] };
  const { getUserAnnouncements } = loadModule("src/utils/controllers/users/getAnnouncements.ts", {
    "@/lib/prisma": {
      default: {
        user: { findUnique: async () => ({ id: 9 }) },
        announcments: {
          findMany: async ({ select }) =>
            [...bodies]
              .filter(([id]) => !stored.has(id))
              .map(([id, body]) => ({ id, ...(select.body ? { body } : {}) })),
        },
        userAnnouncement: {
          findMany: async () => {
            calls.reads += 1;
            return [...stored].map((id) => ({
              userId: 9,
              announcementId: id,
              announcement: { id, body: bodies.get(id) },
            }));
          },
          createMany: async ({ data }) => {
            for (const { announcementId } of data) {
              calls.created.push(announcementId);
              stored.add(announcementId);
            }
            return { count: data.length };
          },
        },
      },
    },
  });
  const visibleIds = async () => (await getUserAnnouncements(9)).map((row) => row.announcementId);
  return { visibleIds, calls };
}

test("stored digest posts from older versions are hidden at once", async () => {
  const bodies = new Map([[1, unversioned], [2, digest(4)], [3, digest(5)], [4, digest(6)], [5, manual]]);
  const { visibleIds, calls } = loadPanel({ bodies, storedIds: [1, 2, 3, 4, 5] });
  assert.deepEqual(await visibleIds(), [4, 5]);
  assert.deepEqual(calls, { reads: 1, created: [] });
});

test("only current digest posts and manual posts are added for a user", async () => {
  const bodies = new Map([[1, digest(4)], [2, digest(5)], [3, digest(6)], [4, manual]]);
  const { visibleIds, calls } = loadPanel({ bodies, storedIds: [1] });
  assert.deepEqual(await visibleIds(), [3, 4]);
  assert.deepEqual(calls, { reads: 2, created: [3, 4] });
});

test("a user missing only outdated posts triggers no write and no second read", async () => {
  const bodies = new Map([[1, digest(5)], [2, unversioned], [3, manual]]);
  const { visibleIds, calls } = loadPanel({ bodies, storedIds: [3] });
  assert.deepEqual(await visibleIds(), [3]);
  assert.deepEqual(calls, { reads: 1, created: [] });
});
