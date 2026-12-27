const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const TEAM_ID = "5b0c1f0e-7a55-4a3e-9d0c-0d3f7f6f1a11";

function heldReads() {
  const started = [];
  const { promise: released, resolve: release } = Promise.withResolvers();
  const read = (name, result) => async () => {
    started.push(name);
    await released;
    return result;
  };
  return { started, release, read };
}

function loadOutbox() {
  return loadModule("src/lib/agentWebhooks/outbox.ts", {
    "@/lib/prisma": { default: {} },
    "@/lib/webhooks/credentialScope": { webhookCredentialAllows: async () => true },
    "./queue": { queueAgentWebhookDelivery: async () => {} },
  });
}

function loadCreateBoard(prisma) {
  const { createCreateBoardTool } = loadModule("src/lib/ai/tools/createBoard.ts", {
    ai: { tool: (definition) => definition },
    "@/lib/prisma": { default: prisma },
    "@/lib/planLimits": {},
    "@/lib/mcp/boards/validateManifest": {
      validateBoardManifest: () => assert.fail("a refused request must not reach manifest validation"),
    },
    "@/utils/controllers/projects/boardQuota": {},
    "@/lib/mcp/boards/createBoardFromManifest": {},
    "@/lib/ai/tools/execution": { withToolErrors: (run) => run },
    "@/lib/ai/tools/helpers": {},
  });
  return createCreateBoardTool({ sendStatus: () => {}, user: { id: 6 } }).hypertask_create_board.execute;
}

test("task.created joins the ticket relations and reads the actor and labels together", async () => {
  const { started, release, read } = heldReads();
  const taskQueries = [];
  const deliveries = [];
  const { persistAgentTaskCreatedWebhook } = loadOutbox();

  const pending = persistAgentTaskCreatedWebhook({
    $queryRaw: async () => [{ id: 42 }],
    task: {
      findUnique: async (query) => {
        taskQueries.push(query);
        return {
          id: 42,
          ticketNumber: "HTPR-42",
          projectId: 15,
          title: "Ticket",
          userId: 6,
          agentId: null,
          assignees: [{ userId: 7, agentId: null }],
          taskLabels: [{ label: { id: "label-1", value: "Urgent" } }],
        };
      },
      update: async () => ({ id: 42 }),
    },
    user: { findUnique: read("actor", { displayName: "Author" }) },
    label: { findMany: read("labels", [{ id: "label-1", value: "Urgent" }]) },
    agentWebhookSubscription: { findMany: async () => [{ id: "hook-1", agentId: "agent-1" }] },
    agentWebhookDelivery: {
      create: async ({ data }) => {
        deliveries.push(data);
        return data;
      },
    },
  }, { taskId: 42 });
  await new Promise(setImmediate);
  const startedBeforeRelease = [...started];
  release();
  const deliveryIds = await pending;

  assert.deepEqual(startedBeforeRelease, ["actor", "labels"]);
  assert.equal(taskQueries.length, 1);
  assert.equal(taskQueries[0].relationLoadStrategy, "join");
  assert.equal(deliveryIds.length, 1);
  assert.equal(deliveries.length, 1);
  assert.deepEqual(deliveries[0].payload.actor, { userId: 6, agentId: null, displayName: "Author" });
  assert.deepEqual(deliveries[0].payload.labels, [{ id: "label-1", value: "Urgent" }]);
  assert.deepEqual(deliveries[0].payload.assignees, [{ userId: 7, agentId: null }]);
});

for (const [missing, dbUser, expected] of [
  ["user", null, { success: false, error: "User not found" }],
  ["team", { id: 6, accountId: null }, {
    success: false,
    error: "Not found",
    message: "Team not found",
    details: { field: "team_id", code: "not_found" },
  }],
]) {
  test(`creating a board starts every access read at once and reports a missing ${missing}`, async () => {
    const { started, release, read } = heldReads();
    const memberQueries = [];
    const readMember = read("member", null);
    const createBoard = loadCreateBoard({
      user: { findUnique: read("user", dbUser) },
      team: { findUnique: read("team", null) },
      member_Team: {
        findFirst: (query) => {
          memberQueries.push(query);
          return readMember();
        },
      },
    });

    const pending = createBoard({ team_id: TEAM_ID, manifest: {} });
    await new Promise(setImmediate);
    const startedBeforeRelease = [...started];
    release();

    assert.deepEqual(await pending, expected);
    assert.deepEqual(startedBeforeRelease, ["user", "team", "member"]);
    assert.deepEqual(memberQueries.map(({ where }) => where), [
      { userId: 6, teamId: TEAM_ID, status: "Accepted" },
    ]);
  });
}
