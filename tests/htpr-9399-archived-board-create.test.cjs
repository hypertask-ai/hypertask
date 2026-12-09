const assert = require("node:assert/strict");
const { test } = require("node:test");
const { loadModule: load } = require("./helpers/loadModule.cjs");

const ARCHIVED_BOARD = { id: 11514, name: "project-11514", title: "Fleet CI & Infra", status: "Archive" };
const ARCHIVED_MESSAGE = 'Board "Fleet CI & Infra" is archived, so it cannot take new tickets.';

function globalCreate(board) {
  const writes = [];
  const prisma = {
    user: { findUnique: async () => ({ id: 6, displayName: "Val", photoURL: null, email: "v@example.com" }) },
    project: { findFirst: async () => board },
    task: { create: async (input) => { writes.push(input); return { id: 77 }; } },
  };
  const { POST } = load("src/lib/api/task-writes/create-global.ts", {
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@/lib/flags": { isFeatureEnabled: async (_key) => false },
  });
  const call = () => POST({
    headers: new Headers(),
    cookies: {},
    json: async () => ({ projectId: board.id, title: "A ticket", description: "A note" }),
  }, { userId: 6 });
  return { call, writes };
}

test("creating a ticket through the app on an archived board is refused by name", async () => {
  const { call, writes } = globalCreate(ARCHIVED_BOARD);
  const response = await call();
  assert.equal(response.status, 400);
  assert.equal((await response.json()).message, ARCHIVED_MESSAGE);
  assert.equal(writes.length, 0);
});
