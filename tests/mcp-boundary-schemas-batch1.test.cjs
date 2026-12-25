const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");

const API = "src/app/api/mcp";
const LEASE_TOKEN = "11111111-1111-4111-8111-111111111111";
const ctx = { user: { id: 6 }, agentId: "agent-1", teamScope: null };

function harness(route) {
  const reached = [];
  const record = (name, result) => async (...args) => {
    reached.push([name, args]);
    return result;
  };
  const prisma = {
    agent: { findFirst: record("agent", null) },
    notification: { updateMany: record("seen", { count: 0 }) },
  };
  const { POST } = load(`${API}/${route}/route.ts`, {
    "@/lib/prisma": { default: prisma },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      checkMcpRouteRateLimit: async () => null,
      validateMcpRouteAuth: async () => ctx,
    },
    "@/lib/mcp/auth": {},
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/mcp/tasks/agentMutationFence": { TaskTeamScopeError: class extends Error {} },
    "@/lib/mcp/tasks/resolveTask": {
      findTaskByIdentifier: record("task", null),
      taskIdentifierErrorResponse: () => null,
    },
    "@/lib/agents/chatContentScope": {},
    "@/lib/agents/chatBroadcast": {},
    "@/lib/agents/chatHeartbeat": {
      refreshAgentChatHeartbeat: record("heartbeat", new Date("2026-12-25T00:00:00Z")),
    },
    "@/lib/flags": { isFeatureEnabled: async () => true },
    "@/lib/flags/definitions/htpr-7742-agent-chat-all": {},
    "@/lib/realtime/server": {},
    "@/utils/controllers/projects/getAllIncludes": {},
    "@/utils/controllers/notifications/boardAccess": { notificationBoardAccessWhere: () => ({}) },
  });
  return { POST, reached };
}

async function send(route, body) {
  const { POST, reached } = harness(route);
  const response = await POST(
    new Request(`http://localhost/api/mcp/${route}`, {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
  return { status: response.status, json: await response.json(), reached };
}

const TEXT = "text must be 1 to 2000 characters";
const CLIENT_ID = "clientMessageId must be 8 to 64 letters, digits, dashes or underscores";
const EMPTY = "Expected an empty object";
const NO_IDS = "notification_ids must be a non-empty array.";
const TASK_ID = "task_id must be a positive integer";
const TTL = "ttl_seconds must be a finite number";
const TOKEN = "lease_token must be a UUID";
const BOOLEANS = "assignment preconditions must be booleans";

const leaseRejections = [
  ["{", "Request body must be valid JSON"],
  ["null", "Request body must be a JSON object"],
  ["[]", "Request body must be a JSON object"],
  [{}, TASK_ID],
  [{ task_id: "1" }, TASK_ID],
  [{ task_id: 1.5 }, TASK_ID],
  [{ task_id: 0, lease_token: "nope" }, TASK_ID],
  [{ task_id: 1, lease_token: null }, TOKEN],
  [{ task_id: 1, lease_token: "nope" }, TOKEN],
];
const ttlRejections = [
  [{ task_id: 1, ttl_seconds: null }, TTL],
  [{ task_id: 1, ttl_seconds: "60", lease_token: "nope" }, TTL],
  ['{"task_id":1,"ttl_seconds":1e999}', TTL],
];

const rejections = {
  "chat/activity": [
    ["{", TEXT],
    ["null", TEXT],
    ["[]", TEXT],
    [{ clientMessageId: "bad" }, TEXT],
    [{ text: "   ", clientMessageId: "client-1" }, TEXT],
    [{ text: "a".repeat(2001), clientMessageId: "client-1" }, TEXT],
    [{ text: "\u{1F600}".repeat(1001), clientMessageId: "client-1" }, TEXT],
    [{ text: "hello" }, CLIENT_ID],
    [{ text: "hello", clientMessageId: 12345678 }, CLIENT_ID],
    [{ text: "hello", clientMessageId: "short" }, CLIENT_ID],
  ],
  "chat/heartbeat": [
    ["{", "Invalid JSON"],
    ["null", EMPTY],
    ["[]", EMPTY],
    [{ extra: 1 }, EMPTY],
    ['{"__proto__":1}', EMPTY],
  ],
  "inbox/seen": [
    ["{", "Invalid JSON body."],
    ["null", "JSON body must be an object."],
    ["[]", "JSON body must be an object."],
    [{}, NO_IDS],
    [{ notification_ids: "1" }, NO_IDS],
    [{ notification_ids: [] }, NO_IDS],
    [{ notification_ids: Array(101).fill(1) }, "notification_ids cannot exceed 100 entries."],
    [{ notification_ids: [true, [5], null, 0, -1, 1.5, "x"] }, "Provide between 1 and 100 valid notification ids."],
  ],
  "tasks/lease/claim": [
    ...leaseRejections,
    ...ttlRejections,
    [{ task_id: 1, require_assignment: null }, BOOLEANS],
    [{ task_id: 1, require_unassigned: "true" }, BOOLEANS],
    [{ task_id: 1, require_no_agent_assignment: 1 }, BOOLEANS],
    [
      { task_id: 1, require_assignment: true, require_unassigned: true },
      "assignment preconditions are mutually exclusive",
    ],
  ],
  "tasks/lease/heartbeat": [...leaseRejections, ...ttlRejections],
  "tasks/lease/release": leaseRejections,
};

for (const [route, cases] of Object.entries(rejections)) {
  test(`${route} refuses malformed bodies with their exact message before any lookup`, async () => {
    for (const [body, error] of cases) {
      const result = await send(route, body);
      assert.deepEqual(
        [result.status, result.json, result.reached],
        [400, { success: false, error }, []],
        JSON.stringify(body).slice(0, 120),
      );
    }
  });
}

test("chat/activity accepts trimmed text at the limit and ignores unknown keys", async () => {
  const text = `  ${"a".repeat(2000)}  `;
  const result = await send("chat/activity", { text, clientMessageId: "client-1", extra: true });
  assert.equal(result.status, 404);
  assert.deepEqual(result.reached.map(([name]) => name), ["agent"]);
});

test("chat/heartbeat accepts an empty object", async () => {
  const result = await send("chat/heartbeat", {});
  assert.deepEqual(result.json, { success: true, heartbeat_at: "2026-12-25T00:00:00.000Z" });
});

test("inbox/seen normalizes numeric strings, drops invalid ids and removes duplicates", async () => {
  const result = await send("inbox/seen", { notification_ids: ["7", 7, " 8 ", true, [5], -1], extra: true });
  assert.equal(result.status, 200);
  assert.deepEqual(result.reached[0][1][0].where.id, { in: [7, 8] });
});

for (const [route, extra] of [
  ["tasks/lease/claim", { ttl_seconds: -5, require_assignment: true, require_unassigned: false }],
  ["tasks/lease/heartbeat", { ttl_seconds: 0.5 }],
  ["tasks/lease/release", { ttl_seconds: "ignored" }],
]) {
  test(`${route} accepts optional fields and ignores unknown keys`, async () => {
    for (const body of [
      { task_id: 42 },
      { task_id: 42, lease_token: LEASE_TOKEN.toUpperCase(), unknown: null, ...extra },
    ]) {
      const result = await send(route, body);
      assert.equal(result.status, 404);
      assert.deepEqual(result.reached[0][1][1], { task_id: 42 });
    }
  });
}
