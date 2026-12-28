const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const settle = () => new Promise((resolve) => setImmediate(resolve));
const agentMember = { id: "agent-1", displayName: "Helper" };

function harness(reads) {
  const events = [];
  const read = (name, fallback) => async (...args) => {
    events.push(name);
    return reads[name] ? reads[name](...args) : fallback;
  };
  const getMembers = (projectId) => {
    events.push(`members:${projectId}`);
    return reads.members ? reads.members(projectId) : Promise.resolve({ members: [agentMember] });
  };
  const stubs = {
    "@/lib/prisma": { default: {
      user: { findUnique: read("user", { id: 6 }) },
      task: { findUnique: read("task", { id: 42, title: "Task", projectId: 15, uniqueIndex: 9 }) },
      assignees: { findMany: read("assignees", []) },
      agent: { findFirst: read("agent", { id: "agent-1" }) },
    } },
    "@/lib/identity": { userIdSchema: { parse: (id) => id }, agentIdSchema: { parse: (id) => id } },
    "@/utils/controllers/projects/getProjectMembers": { getProjectMembers: getMembers },
    "@/utils/controllers/assignees/assign": { default: read("assign", { status: 200, json: {} }) },
    "@/utils/controllers/agents/boardMembers": { isAgentOnBoard: read("onBoard", true) },
    "@/lib/ai/bulkConfirmation": { requireCrossMessageConfirmation: async () => "preview" },
    "@/lib/realtime/server": { broadcastBoardChange: async () => {} },
    "@/lib/mcp/boards/links": { buildMcpTaskUrl: () => "url" },
    "@/lib/ai/tools/execution": { resolveTaskForTool: read("resolve") },
    "@/lib/ai/tools/helpers": { sanitizeForJson: (value) => value, buildActivityUser: (value) => value },
    "@/lib/ai/chatStream/errors": { errorMessage: (error) => error.message },
  };
  const context = {
    user: { id: 6 }, actingAgentId: null, requestingUserId: 6, confirmationSessionId: "session",
    bulkPreviewsIssued: new Set(), bulkScopePreviews: new Map(),
  };
  const mutateAll = (input) =>
    loadModule("src/lib/ai/tools/taskAssignees.ts", stubs).createTaskAssigneeMutation(context)(input, "assign");
  const mutateOne = () => loadModule("src/lib/ai/tools/taskAssigneeMutation.ts", stubs)
    .createSingleTaskAssigneeMutation(context, { users: ["agent-1"] }, "assign", { id: 6 }, getMembers)(
      { identifier: { task_id: 42 }, resolution: { task: { id: 42, projectId: 15 } } });
  return { events, mutateAll, mutateOne };
}

test("bulk previews overlap their reads and survive a rejected user read", async () => {
  const resolveGate = Promise.withResolvers();
  const memberGate = Promise.withResolvers();
  const h = harness({
    resolve: async (_user, { task_id }) => {
      await resolveGate.promise;
      return { task: { id: task_id, projectId: task_id * 10 } };
    },
    user: async () => { throw new Error("user failed"); },
    members: async () => { await memberGate.promise; return { members: [agentMember] }; },
    task: async ({ where }) => ({ id: where.id, title: "Task", projectId: where.id * 10, uniqueIndex: 1 }),
  });
  const pending = h.mutateAll({ task_ids: [1, 2], users: ["agent-1"], confirmed: false });
  await settle();
  assert.deepEqual([...h.events].sort(), ["resolve", "resolve", "user"]);
  resolveGate.resolve();
  await settle();
  assert.deepEqual(h.events.slice(3), ["members:10", "members:20"]);
  memberGate.resolve();
  const result = await pending;
  assert.equal(result.confirmation_required, true);
  assert.deepEqual(result.affected.map(({ task_id }) => task_id), [1, 2]);
});

test("per-task reads start together and a missing task is reported first", async () => {
  const gate = Promise.withResolvers();
  const h = harness({
    task: async () => { await gate.promise; return null; },
    members: async () => { throw new Error("members failed"); },
    assignees: async () => { throw new Error("assignees failed"); },
  });
  const pending = h.mutateOne();
  await settle();
  assert.deepEqual([...h.events].sort(), ["assignees", "members:15", "task"]);
  gate.resolve();
  assert.deepEqual(await pending, { success: false, error: "Task not found" });
});

test("a task moved after resolution uses its new board members", async () => {
  const h = harness({ task: async () => ({ id: 42, title: "Task", projectId: 16, uniqueIndex: 9 }) });
  const result = await h.mutateOne();
  assert.deepEqual(h.events.filter((name) => name.startsWith("members")), ["members:15", "members:16"]);
  assert.deepEqual(result.task.changed_agent_ids, ["agent-1"]);
});

test("agent checks overlap and an ownership refusal hides a board check error", async () => {
  const gate = Promise.withResolvers();
  const h = harness({
    agent: async () => { await gate.promise; return null; },
    onBoard: async () => { throw new Error("board check failed"); },
  });
  const pending = h.mutateOne();
  await settle();
  assert.deepEqual(h.events.slice(3), ["agent", "onBoard"]);
  gate.resolve();
  const result = await pending;
  assert.match(result.failures[0].error, /not found or not owned by you/);
  assert.equal(h.events.includes("assign"), false);
});
