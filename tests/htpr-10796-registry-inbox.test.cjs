const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const options = { cache: new Map() };
const inbox = loadModule("src/lib/mcp/registry/inbox.ts", {}, options);
const tools = loadModule("src/lib/mcp-server/validations/inbox.validation.ts", {}, options);

async function call(name, { body, query = "", agentId = null } = {}) {
  const ids = [];
  const notification = { findMany: async () => [{ id: 1, taskId: 5, projectId: 7 }], updateMany: async ({ where }) => (ids.push(where.id.in), { count: 1 }) };
  const route = loadModule(`src/lib/mcp/operations/inbox/${name}/operation.ts`, {
    ...Object.fromEntries(["auth/agentScope", "mcp/agents", "mcp/auth", "mcp/operations/inbox/list/blockers", "configs/general.config"].map((file) => [`@/lib/${file}`, {}])),
    "@/lib/api/refusal": { RefusalError: class extends Error {} }, "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash() {} },
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (run) => run, checkMcpRouteRateLimit: async () => null, validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId, teamScope: null }) },
    "@/lib/mcp/tasks/agentMutationFence": { TaskTeamScopeError: class extends Error {} },
    "@/lib/prisma": { default: { notification, $transaction: name === "unarchive" ? (async (fn) => fn({ notification, $executeRaw: async () => 0, reminder: { findMany: async () => [] } })) : (async () => []) } },
    "@/lib/taskCardActions/writeLocks": { TASK_INBOX_REMINDER_LOCK_CLASS: 1 },
    "@/lib/realtime/server": { broadcastInboxChange() {} },
    "@/utils/controllers/reminders/inboxReminderJobs": {}, "@/utils/controllers/reminders/revision": {}, "@/utils/controllers/tasks/myTasksSnooze": {},
    "@/utils/controllers/notifications/boardAccess": { notificationBoardAccessWhere: () => ({}) }, "@/utils/controllers/projects/getAllIncludes": {},
    "@/utils/controllers/notifications/getAll": { default: async () => ({ status: 200, json: { structuredData: {}, notifications: [] } }) }, "@/utils/controllers/notifications/getStructuredInboxForAgent": {},
  });
  const method = name === "list" ? "GET" : "POST";
  const response = await route[method](new NextRequest(`http://localhost/api/mcp/inbox/${name}?${query}`, { method, body: JSON.stringify(body) }));
  return { status: response.status, body: await response.json(), ids: ids.at(-1) };
}

test("MCP tools use the registry inbox schemas", () => {
  assert.equal(tools.getInboxListBaseSchema(), inbox.inboxListOperation.requestFields);
  assert.equal(tools.InboxListInputSchema, inbox.inboxListOperation.request);
  assert.equal(tools.InboxArchiveInputSchema, inbox.inboxArchiveOperation.request);
  assert.equal(tools.InboxUnarchiveInputSchema, inbox.inboxUnarchiveOperation.request);
});

test("inbox routes keep accepting legacy input and match the registry responses", async () => {
  const many = Array.from({ length: 101 }, (_, index) => index + 1);
  const remind_at = new Date(Date.now() + 3_600_000).toISOString();
  for (const [name, operation, input, ids] of [
    ["list", inbox.inboxListOperation, { query: "user_id=abc&project_id=abc" }],
    ["archive", inbox.inboxArchiveOperation, { body: { notification_ids: ["7", 7, 8], extra: 1 } }, [7, 8]],
    ["archive", inbox.inboxRemindOperation, { body: { notification_ids: [1], remind_at } }],
    ["unarchive", inbox.inboxUnarchiveOperation, { body: { notification_ids: ["7abc", ...many] } }, [7, ...many]],
  ]) {
    const result = await call(name, input);
    assert.deepEqual([result.status, result.ids], [200, ids], JSON.stringify(result.body));
    assert.deepEqual(operation.response.parse(result.body), result.body);
  }
});

test("inbox refusals keep their status and message", async () => {
  for (const [name, input, status, error] of [
    ["archive", { body: { notification_ids: Array(101).fill("x") } }, 400, "notification_ids must contain 1-100 entries."],
    ["archive", { body: { notification_ids: ["7abc"], remind_at: null } }, 400, "Invalid notification id."],
    ["archive", { body: { notification_ids: [1], remind_at: null } }, 400, "remind_at must be a future ISO timestamp within one year."],
    ["archive", { body: null }, 500, "Internal server error"],
    ["unarchive", { body: {} }, 400, "notification_ids must be a non-empty array."],
    ["unarchive", { body: { notification_ids: ["x", 0] } }, 400, "No valid notification ids provided."],
    ["list", { query: "agent_invocations=true" }, 403, "agent_invocations requires an agent token"],
    ["list", { query: "agent_invocations=true&project_id=15&task_id=0", agentId: "a" }, 400, "project_id and task_id must be positive integers"],
  ]) {
    const result = await call(name, input);
    assert.deepEqual([result.status, result.body], [status, { success: false, error }]);
  }
});
