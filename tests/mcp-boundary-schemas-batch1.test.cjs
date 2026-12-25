const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const unused = ["mcp/auth", "agents/chatContentScope", "agents/chatBroadcast", "realtime/server", "mcp/tasks/agentMutationFence"];

async function send(route, body) {
  const reached = [];
  const record = (result) => async (...args) => (reached.push(args), result);
  const { POST } = load(`src/app/api/mcp/${route}/route.ts`, {
    ...Object.fromEntries(unused.map((name) => [`@/lib/${name}`, {}])),
    "@/lib/prisma": { default: { agent: { findFirst: record(null) }, notification: { updateMany: record({ count: 0 }) } } },
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (handler) => handler, checkMcpRouteRateLimit: async () => null, validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId: "agent-1", teamScope: null }) },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/mcp/tasks/resolveTask": { findTaskByIdentifier: record(null), taskIdentifierErrorResponse: () => null },
    "@/lib/agents/chatHeartbeat": { refreshAgentChatHeartbeat: record(new Date(0)) },
    "@/lib/flags": stubFlags({ "htpr-7742-agent-chat-all": true }),
    "@/utils/controllers/projects/getAllIncludes": {},
    "@/utils/controllers/notifications/boardAccess": { notificationBoardAccessWhere: () => ({}) },
  });
  const response = await POST(new Request("http://localhost", { method: "POST", body }));
  return { status: response.status, json: await response.json(), reached };
}

const id = '"clientMessageId":"client-1"';
const leased = '{"task_id":42,"lease_token":"AAAAAAAA-1111-4111-8111-111111111111","extra":1';
const lease = {
  "Request body must be valid JSON": ["{"], "Request body must be a JSON object": ["null", "[]"],
  "task_id must be a positive integer": ["{}", '{"task_id":"1"}', '{"task_id":1.5}', '{"task_id":0,"lease_token":"x"}'],
  "lease_token must be a UUID": ['{"task_id":1,"lease_token":null}', '{"task_id":1,"lease_token":"x"}'],
};
const ttl = { "ttl_seconds must be a finite number": ["null", '"60"', "1e999"].map((v) => `{"task_id":1,"ttl_seconds":${v}}`) };
const cases = {
  "chat/activity": [404, [`{"text":"  ${"a".repeat(2000)}  ",${id},"extra":1}`], {
    "text must be 1 to 2000 characters": ["{", "null", "[]", '{"clientMessageId":"bad"}', `{"text":"  ",${id}}`, `{"text":"${"a".repeat(2001)}",${id}}`, `{"text":"${"😀".repeat(1001)}",${id}}`],
    "clientMessageId must be 8 to 64 letters, digits, dashes or underscores": ['{"text":"a"}', '{"text":"a","clientMessageId":12345678}', '{"text":"a","clientMessageId":"short"}'],
  }],
  "chat/heartbeat": [200, ["{}"], { "Invalid JSON": ["{"], "Expected an empty object": ["null", "[]", '{"extra":1}', '{"__proto__":1}'] }],
  "inbox/seen": [200, ['{"notification_ids":["7",7," 8 ",true,[5],-1],"extra":1}'], {
    "Invalid JSON body.": ["{"], "JSON body must be an object.": ["null", "[]"],
    "notification_ids must be a non-empty array.": ["{}", '{"notification_ids":"1"}', '{"notification_ids":[]}'],
    "notification_ids cannot exceed 100 entries.": [`{"notification_ids":[${Array(101).fill(1)}]}`],
    "Provide between 1 and 100 valid notification ids.": ['{"notification_ids":[true,[5],null,0,-1,1.5,"x"]}'],
  }],
  "tasks/lease/claim": [404, ['{"task_id":42}', `${leased},"ttl_seconds":-5,"require_assignment":true,"require_unassigned":false}`], {
    ...lease, ...ttl,
    "assignment preconditions must be booleans": ['{"task_id":1,"require_assignment":null}', '{"task_id":1,"require_unassigned":"true"}', '{"task_id":1,"require_no_agent_assignment":1}'],
    "assignment preconditions are mutually exclusive": ['{"task_id":1,"require_assignment":true,"require_unassigned":true}'],
  }],
  "tasks/lease/heartbeat": [404, ['{"task_id":42}', `${leased},"ttl_seconds":0.5}`], { ...lease, ...ttl }],
  "tasks/lease/release": [404, ['{"task_id":42}', `${leased},"ttl_seconds":"ignored"}`], lease],
};

for (const [route, [status, accepted, rejected]] of Object.entries(cases)) {
  test(`${route} accepts valid bodies and refuses malformed ones before any lookup`, async () => {
    for (const body of accepted) {
      const result = await send(route, body);
      assert.deepEqual([result.status, result.reached.length], [status, 1], body);
      if (route === "inbox/seen") assert.deepEqual(result.reached[0][0].where.id, { in: [7, 8] });
      if (route.startsWith("tasks/")) assert.deepEqual(result.reached[0][1], { task_id: 42 });
    }
    for (const [error, bodies] of Object.entries(rejected)) {
      for (const body of bodies) assert.deepEqual(await send(route, body), { status: 400, json: { success: false, error }, reached: [] }, body);
    }
  });
}
