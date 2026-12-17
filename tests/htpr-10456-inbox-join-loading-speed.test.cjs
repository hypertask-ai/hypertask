const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadModule } = require("./helpers/loadModule.cjs");

test("markQuietAgentMentions joins notification relations and marks quiet mentions accurately", async () => {
  const { markQuietAgentMentions } = loadModule("src/utils/controllers/notifications/quietOwnerInbox.ts", {});
  let findManyArgs;
  const rows = [
    { type: "Mentioned", taskId: 7, fromAgentId: "agent-a", comment: { text: "<p>FYI</p>" }, createdAt: "2026-01-01T00:00:00.000Z" },
    { type: "Mentioned", taskId: 8, fromAgentId: "agent-a", comment: { text: "<p>Question: ok?</p>" }, createdAt: "2026-01-01T10:00:00.000Z" },
  ];
  const db = {
    comment: {
      groupBy: async () => [
        { taskId: 7, _max: { createdAt: null } },
        { taskId: 8, _max: { createdAt: new Date("2026-01-01T09:00:00.000Z") } },
      ],
    },
    notification: {
      findMany: async (args) => {
        findManyArgs = args;
        return [];
      },
    },
    assignees: { findMany: async () => [] },
  };
  const marked = await markQuietAgentMentions(db, 6, rows);
  assert.equal(findManyArgs.relationLoadStrategy, "join");
  assert.deepEqual(marked.map((row) => row.quietImportant === true), [true, false]);
});

test("getAll joins relations on human-facing comment and earner queries", () => {
  const source = fs.readFileSync(path.resolve(__dirname, "../src/utils/controllers/notifications/getAll.ts"), "utf8");
  const human = source.slice(
    source.indexOf("const humanFacingCommentRowsPromise"),
    source.indexOf("const activeNotificationTypeRows"),
  );
  const earner = source.slice(
    source.indexOf("const earnerRows"),
    source.indexOf("notificationsWithActors,\n          earnerRows,"),
  );
  assert.match(human, /prisma\.notification\.findMany\(\{[\s\S]*relationLoadStrategy: "join"/);
  assert.match(earner, /prisma\.notification\.findMany\(\{[\s\S]*relationLoadStrategy: "join"/);
});
