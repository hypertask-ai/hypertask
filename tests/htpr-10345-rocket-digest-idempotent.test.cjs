const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

function loadCreateAnnouncement(client) {
  return loadModule("src/utils/controllers/announcements/createAnnouncement.ts", {
    "@/lib/prisma": { default: client },
  }).createAnnouncement;
}

function installRecipients({ announcementId = 501, pages = [], existing = [] } = {}) {
  const rows = new Map();
  for (const userId of existing) rows.set(`${announcementId}:${userId}`, { userId, announcementId });
  const calls = [];

  const client = {
    announcments: {
      create: async () => ({ id: announcementId }),
    },
    user: {
      findMany: async ({ skip = 0, take = 40 }) => {
        calls.push({ skip, take });
        return pages[Math.floor(skip / take)] ?? [];
      },
    },
    userAnnouncement: {
      createMany: async ({ data, skipDuplicates = false }) => {
        let inserted = 0;
        for (const row of data) {
          const key = `${row.announcementId}:${row.userId}`;
          if (rows.has(key)) {
            if (skipDuplicates) continue;
            throw new Error("Unique constraint failed on the constraint: `UserAnnouncement_userId_announcementId_key`");
          }
          rows.set(key, row);
          inserted += 1;
        }
        return { count: inserted };
      },
    },
  };

  return { client, rows, calls };
}

test("rocket digest fanout tolerates duplicate users across offset pages", async () => {
  const { client, rows } = installRecipients({
    pages: [[{ id: 1 }, { id: 2 }], [{ id: 2 }, { id: 3 }]],
  });
  const createAnnouncement = loadCreateAnnouncement(client);

  await createAnnouncement({ body: { title: "Latest updates" }, batchSize: 2 });

  assert.deepEqual([...rows.keys()].sort(), ["501:1", "501:2", "501:3"]);
});

test("rocket digest fanout tolerates duplicate users within a page", async () => {
  const { client, rows } = installRecipients({
    pages: [[{ id: 4 }, { id: 4 }]],
  });
  const createAnnouncement = loadCreateAnnouncement(client);

  await createAnnouncement({ body: { title: "Latest updates" }, batchSize: 40 });

  assert.deepEqual([...rows.keys()], ["501:4"]);
});

test("rocket digest fanout skips recipients another request already created", async () => {
  const { client, rows } = installRecipients({
    pages: [[{ id: 1 }]],
    existing: [1],
  });
  const createAnnouncement = loadCreateAnnouncement(client);

  await createAnnouncement({ body: { title: "Latest updates" }, batchSize: 40 });

  assert.deepEqual([...rows.keys()], ["501:1"]);
});

test("welcome announcements skip recipient rows another request already created", async () => {
  const { client, rows } = installRecipients({
    existing: [1],
  });
  const createAnnouncement = loadCreateAnnouncement(client);

  await createAnnouncement({ body: { newUserMark: true }, batchSize: 40 });

  assert.deepEqual([...rows.keys()].sort(), ["501:1", "501:193", "501:4", "501:46", "501:6"]);
});
