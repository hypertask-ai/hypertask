const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

function recordingRead(result) {
  const queries = [];
  return {
    queries,
    read: async (query) => {
      queries.push(query);
      return result;
    },
  };
}

test("the ticket agent log joins each run and its agent", async () => {
  const { queries, read } = recordingRead([
    {
      id: "activity-1",
      runId: "run-1",
      type: "THOUGHT",
      text: "Working",
      createdAt: new Date("2026-12-27T10:00:00.000Z"),
      run: { agentId: "agent-1", agent: { displayName: "Runner" } },
    },
  ]);
  const { loadTaskAgentLog } = loadModule("src/lib/agentRuns/taskAgentLog.ts", {
    "@/lib/prisma": { default: { agentRunActivity: { findMany: read } } },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
  });

  const entries = await loadTaskAgentLog({
    taskId: 42,
    userId: 6,
    callerAgentId: null,
    teamScope: null,
    limit: 20,
  });

  assert.deepEqual(entries, [
    {
      id: "activity-1",
      agentId: "agent-1",
      agentName: "Runner",
      runId: "run-1",
      type: "thought",
      text: "Working",
      createdAt: "2026-12-27T10:00:00.000Z",
    },
  ]);
  assert.equal(queries.length, 1);
  assert.equal(queries[0].relationLoadStrategy, "join");
});

test("the board manifest joins its columns and keeps the access filter", async () => {
  const { queries, read } = recordingRead({
    id: 15,
    title: "Board",
    section: [{ id: 101, section_title: "Shipped", isDone: true, ranking: "a", wipLimit: null }],
  });
  const { createBoardManifestTool } = loadModule("src/lib/ai/tools/boardManifest.ts", {
    "@/lib/prisma": { default: { project: { findFirst: read } } },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: (userId) => ({ ownerId: userId }) },
    ai: { tool: (definition) => definition },
    "@/lib/ai/tools/execution": { withToolErrors: (execute) => execute },
    "@/lib/ai/tools/helpers": { sanitizeForJson: (value) => value },
  });
  const tools = createBoardManifestTool({ sendStatus: () => undefined, user: { id: 6 } });

  const manifest = await tools.hypertask_board_manifest.execute({ project_id: 15 });

  assert.deepEqual(manifest, {
    success: true,
    projectId: 15,
    boardTitle: "Board",
    columns: [{ id: 101, title: "Shipped", position: "a", role: "done", wipLimit: null }],
    transitions: "any",
  });
  assert.equal(queries.length, 1);
  assert.equal(queries[0].relationLoadStrategy, "join");
  assert.deepEqual(queries[0].where, { id: 15, status: "Normal", ownerId: 6 });
});

test("a reaction webhook joins the ticket of the agent comment", async () => {
  const comment = {
    id: 55,
    text: "Ready",
    agentId: "agent-1",
    task: { id: 9, projectId: 15, ticketNumber: "TST-9", title: "Ticket" },
  };
  const { queries, read } = recordingRead(comment);
  const { prepareCommentReactionWebhook } = loadModule("src/lib/agentWebhooks/commentReaction.ts", {
    "@/lib/prisma": { default: { comment: { findUnique: read } } },
    "./outbox": {},
  });

  const prepared = await prepareCommentReactionWebhook({
    commentId: 55,
    reactorUserId: 6,
    reactorIsAgent: false,
    emoji: "👍",
    added: true,
  });

  assert.deepEqual(prepared, { agentId: "agent-1", comment });
  assert.equal(queries.length, 1);
  assert.equal(queries[0].relationLoadStrategy, "join");
  assert.deepEqual(queries[0].where, { id: 55 });
});
