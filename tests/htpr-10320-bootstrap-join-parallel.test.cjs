const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

test("getAllTeamsSidebarOptimized joins team relations and filters teams without projects", async () => {
  let query;
  const teams = [
    { id: 1, title: "Visible", projects: [{ id: 11 }] },
    { id: 2, title: "Empty", projects: [] },
  ];
  const loaded = loadModule("src/utils/controllers/teams/getAllSidebarOptimized.ts", {
    "@/lib/prisma": { default: { team: { findMany: async (received) => { query = received; return teams; } } } },
  });

  const result = await loaded.default(7);
  assert.equal(query.relationLoadStrategy, "join");
  assert.equal(query.where.OR[0].googleAccount.userId, 7);
  assert.equal(query.where.OR[1].projects.some.status, "Normal");
  assert.equal(result.status, 200);
  assert.deepEqual(result.json, [{ id: 1, title: "Visible", projects: [{ id: 11 }] }]);
});

test("getUserAnnouncements reads missing and stored announcements concurrently and joins user announcements", async () => {
  const calls = [];
  let started = 0;
  const observed = [];
  const loaded = loadModule("src/utils/controllers/users/getAnnouncements.ts", {
    "@/lib/flags": stubFlags({ "htpr-9064-latest-updates-week": false }),
    "@/lib/prisma": {
      default: {
        user: {
          findUnique: async (query) => {
            calls.push(["user", query]);
            return { id: 9 };
          },
        },
        announcments: {
          findMany: async (query) => {
            calls.push(["announcments", query]);
            started++;
            await Promise.resolve();
            observed.push(started);
            return [];
          },
        },
        userAnnouncement: {
          createMany: async () => { calls.push(["createMany"]); return { count: 0 }; },
          findMany: async (query) => {
            calls.push(["userAnnouncement", query]);
            started++;
            await Promise.resolve();
            observed.push(started);
            return [];
          },
        },
      },
    },
  });

  await loaded.getUserAnnouncements(9);
  assert.deepEqual(observed, [2, 2]);
  assert.equal(calls.find(([kind]) => kind === "userAnnouncement")[1].relationLoadStrategy, "join");
  assert.equal(calls.some(([kind]) => kind === "createMany"), false);
});

test("getUserAnnouncements returns null without touching announcements when the user is missing", async () => {
  const calls = [];
  const loaded = loadModule("src/utils/controllers/users/getAnnouncements.ts", {
    "@/lib/flags": stubFlags({ "htpr-9064-latest-updates-week": false }),
    "@/lib/prisma": {
      default: {
        user: { findUnique: async () => null },
        announcments: { findMany: async () => { calls.push("announcments"); return [{ id: 3 }]; } },
        userAnnouncement: {
          createMany: async () => { calls.push("createMany"); return { count: 1 }; },
          findMany: async () => { calls.push("userAnnouncement"); return []; },
        },
      },
    },
  });

  assert.equal(await loaded.getUserAnnouncements(9), null);
  assert.deepEqual(calls, []);
});
