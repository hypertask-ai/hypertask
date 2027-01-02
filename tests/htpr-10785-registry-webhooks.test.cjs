const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const options = { cache: new Map() };
const { agentWebhookOperation, boardWebhookOperations } = loadModule("src/lib/mcp/registry/webhooks.ts", {}, options);
const webhook = loadModule("src/lib/mcp-server/validations/webhook.validation.ts", {}, options);
const createdAt = new Date("2026-12-01T09:00:00.000Z");

function webhookRoute({ createError } = {}) {
  const managed = [];
  const created = [];
  const row = {
    id: "sub-1", projectId: 15, url: "https://a.example/hook", secret: "sealed", events: [], active: true,
    createdAt, lastDeliveryAt: null, lastDeliveryOk: null,
  };
  const route = loadModule("src/lib/mcp/operations/webhooks/operation.ts", {
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      checkMcpRouteRateLimit: async () => null,
      validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId: "agent-1", teamScope: null }),
    },
    "@/lib/api/refusal": { RefusalError: class extends Error {}, refusalOf: () => null },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/webhooks/signingKeyStore": { sealWebhookSigningKey: () => "sealed", webhookSigningKeyHint: () => "hint" },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/lib/mcp/webhooks/ssrfGuard": { assertSafeWebhookTarget: async () => ({ ok: true }) },
    "@/lib/agentWebhooks/management": {
      AgentWebhookInputError: class extends Error {},
      manageAgentWebhook: async (input) => managed.push(input) && { success: true, scope: "agent" },
    },
    "@/lib/prisma": { default: {
      project: { findFirst: async () => ({ id: 15 }) },
      agentWebhookSubscription: { findUnique: async () => null },
      webhookSubscription: {
        count: async () => 0,
        findMany: async () => [row],
        deleteMany: async () => ({ count: 1 }),
        create: async ({ data }) => {
          if (createError) throw createError;
          created.push(data);
          return { ...row, ...data };
        },
      },
    } },
  });
  const call = async (method, query, body) => {
    const response = await route[method](new NextRequest(`http://localhost/api/mcp/webhooks${query}`, { method, body: body && JSON.stringify(body) }));
    return { status: response.status, body: await response.json() };
  };
  return { call, managed, created };
}

test("MCP tools and REST routes share the same agent webhook schemas", () => {
  assert.equal(webhook.getAgentWebhookInputSchema(), agentWebhookOperation.request);
  assert.equal(agentWebhookOperation.restRequest.in.shape.agent_id, agentWebhookOperation.request.shape.agent_id);
  for (const action of ["get", "delete"]) {
    assert.equal(webhook.AgentWebhookInputSchema.safeParse({ agent_id: "self", action }).success, true);
    assert.equal(agentWebhookOperation.restRequest.safeParse({ agent_id: "self", action }).success, false);
  }
});

test("legacy agent webhook bodies keep their default action, aliases and statuses", async () => {
  for (const [body, status, action] of [
    [{ agent_id: " self " }, 201, "configure"],
    [{ agent_id: "agent-1", action: null, rotate_secret: true }, 201, "rotate"],
    [{ agent_id: "self", action: "test" }, 202, "test"],
    [{ agent_id: "self", action: "replay", delivery_id: "d-1" }, 202, "replay"],
  ]) {
    const { call, managed } = webhookRoute();
    assert.equal((await call("POST", "", body)).status, status);
    assert.deepEqual([managed[0].action, managed[0].agentId, managed[0].deliveryId], [action, "agent-1", body.delivery_id]);
  }
  const { call, managed } = webhookRoute();
  for (const agent_id of ["other", " ", 7, null]) assert.equal((await call("POST", "", { agent_id })).status, 403);
  assert.deepEqual(await call("POST", "", { agent_id: "self", action: "delete" }), {
    status: 400,
    body: { success: false, error: "action must be configure, test, replay, or rotate", code: "invalid_field", field: "action" },
  });
  assert.deepEqual(managed, []);
});

test("legacy board webhook requests keep their statuses, fields and response shape", async () => {
  const { call, created } = webhookRoute();
  const create = await call("POST", "", { project_id: "15", url: " https://a.example/hook ", events: null });
  assert.equal(create.status, 201, JSON.stringify(create.body));
  assert.deepEqual([created[0].projectId, created[0].url, created[0].events], [15, "https://a.example/hook", []]);
  const list = await call("GET", "?project_id=15");
  const removed = await call("DELETE", "?id=%20sub-1%20");
  assert.deepEqual([list.status, removed.status], [200, 200]);
  for (const [name, { body }] of Object.entries({ create, list, delete: removed })) {
    assert.deepEqual(boardWebhookOperations[name].response.parse(body), body, name);
  }

  for (const [method, query, body, field, error] of [
    ["GET", "", undefined, "project_id", "project_id is required"],
    ["DELETE", "?id=%20", undefined, "id", "id or agent_id is required"],
    ["POST", "", { url: "nope" }, "project_id", "project_id is required"],
    ["POST", "", { project_id: 15 }, "url", "url is required"],
    ["POST", "", { project_id: 15, url: "nope" }, "url", "url must be a valid absolute URL"],
    ["POST", "", { project_id: 15, url: "http://a.example" }, "url", "url must use https"],
    ["POST", "", { project_id: 15, url: `https://a.example/${"x".repeat(2000)}` }, "url", "url must be 2000 characters or less"],
  ]) {
    assert.deepEqual(await call(method, query, body), { status: 400, body: { success: false, error, code: "invalid_field", field } });
  }
});

test("agent and board webhook bodies refuse unknown fields before anything is saved", async () => {
  const { call, managed, created } = webhookRoute();
  for (const target of [{ agent_id: "self", url: "https://a.example" }, { project_id: 15, url: "https://a.example" }]) {
    for (const [field, value] of [["evnts", ["x"]], ["dry_run", true]]) {
      const { status, body } = await call("POST", "", { ...target, [field]: value });
      assert.deepEqual([status, body.code, body.field], [400, "invalid_field", field]);
    }
  }
  assert.deepEqual([managed, created], [[], []]);
});

test("an unexpected webhook failure keeps its JSON 500", async () => {
  const { call } = webhookRoute({ createError: new Error("database down") });
  assert.deepEqual(await call("POST", "", { project_id: 15, url: "https://a.example" }), {
    status: 500,
    body: { success: false, error: "Internal server error" },
  });
});
