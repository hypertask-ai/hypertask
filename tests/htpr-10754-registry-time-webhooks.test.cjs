const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const options = { cache: new Map() };
const { timeOperations } = loadModule("src/lib/mcp/registry/time.ts", {}, options);
const { agentWebhookOperation, boardWebhookOperations } = loadModule("src/lib/mcp/registry/webhooks.ts", {}, options);
const time = loadModule("src/lib/mcp-server/validations/time.validation.ts", {}, options);
const webhook = loadModule("src/lib/mcp-server/validations/webhook.validation.ts", {}, options);

const auth = { user: { id: 6 }, agentId: "agent-1", teamScope: null };
const routeWrapper = {
  wrapMcpRoute: (handler) => handler,
  checkMcpRouteRateLimit: async () => null,
  validateMcpRouteAuth: async () => auth,
};
const startedAt = new Date("2026-12-01T09:00:00.000Z");
const entry = { id: 17, taskId: 42, userId: 6, note: null, startedAt, endedAt: startedAt, pausedAt: null };

function webhookRoute({ createError } = {}) {
  const managed = [];
  const created = [];
  const row = {
    id: "sub-1", projectId: 15, url: "https://a.example/hook", secret: "sealed", events: [], active: true,
    createdAt: startedAt, lastDeliveryAt: null, lastDeliveryOk: null,
  };
  const route = loadModule("src/lib/mcp/operations/webhooks/operation.ts", {
    "@/lib/mcp/routeWrapper": routeWrapper,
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

function timeRoute(name, method) {
  const calls = [];
  const record = (result) => async (...args) => calls.push(args) && result;
  const route = loadModule(`src/lib/mcp/operations/time/${name}/operation.ts`, {
    "@/lib/mcp/routeWrapper": routeWrapper,
    "@/lib/mcp/auth": { checkMcpRateLimit: async () => null, validateMcpAuth: async () => auth },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/mcp/tasks/resolveTask": {
      findTaskByStringIdentifier: async (_user, task) => (task === "HTPR-1" ? { id: 42, projectId: 15 } : null),
      taskIdentifierErrorResponse: () => null,
    },
    "@/lib/prisma": { default: { project: { findFirst: async () => ({ id: 15 }) } } },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/lib/timeTracking": {
      TimeTrackingDisabledError: class extends Error {},
      logMinutes: record(entry),
      startTimer: record({ ...entry, endedAt: null }),
      listReport: record([]),
    },
  })[method];
  const call = async (query, body) => {
    const response = await route(new NextRequest(`http://localhost/api/mcp/time/${name}${query}`, { method, body: body && JSON.stringify(body) }));
    return { status: response.status, body: await response.json() };
  };
  return { call, calls };
}

test("MCP tools and REST routes share the same time schemas", () => {
  assert.equal(time.getTimeBaseSchema(), timeOperations.log.request);
  assert.equal(time.getTimeTaskBaseSchema(), timeOperations.start.request);
  assert.equal(time.TimeTaskInputSchema, timeOperations.pause.request);
  const tool = timeOperations.log.request.shape;
  const rest = timeOperations.log.restRequest.shape;
  assert.equal(rest.task, timeOperations.start.request.shape.task);
  assert.equal(timeOperations.start.restRequest.shape.task, rest.task);
  assert.equal(tool.minutes.unwrap(), rest.minutes);
  assert.equal(rest.date, tool.date);
  assert.equal(rest.note, tool.note);
});

test("MCP tools and REST routes share the same agent webhook schemas", () => {
  assert.equal(webhook.getAgentWebhookInputSchema(), agentWebhookOperation.request);
  assert.equal(agentWebhookOperation.restRequest.in.shape.agent_id, agentWebhookOperation.request.shape.agent_id);
  for (const action of ["get", "delete"]) {
    assert.equal(webhook.AgentWebhookInputSchema.safeParse({ agent_id: "self", action }).success, true);
    assert.equal(agentWebhookOperation.restRequest.safeParse({ agent_id: "self", action }).success, false);
  }
});

test("legacy time bodies with padding, unknown fields and odd timezones still work", async () => {
  const start = timeRoute("start", "POST");
  const started = await start.call("", { task: " HTPR-1 ", client: "old" });
  assert.equal(started.status, 200);
  assert.deepEqual(timeOperations.start.response.parse(started.body), started.body);

  for (const [offset, forwarded] of [[-120, -120], ["120", undefined], [900, undefined], [null, undefined]]) {
    const log = timeRoute("log", "POST");
    const { status, body } = await log.call("", { task: "HTPR-1", minutes: 30, note: null, date: "2026-12-01", timezone_offset_minutes: offset, client: "old" });
    assert.equal(status, 200, JSON.stringify(body));
    assert.deepEqual(log.calls[0].slice(2, 7), [30, "agent-1", "2026-12-01", forwarded, null]);
    assert.deepEqual(timeOperations.log.response.parse(body), body);
  }
});

test("invalid time bodies keep their status and message", async () => {
  for (const [body, status, error] of [
    [{ minutes: 5 }, 400, "task must be a task ID, unique index, or ticket ID"],
    [{ task: 42, minutes: 5 }, 400, "task must be a task ID, unique index, or ticket ID"],
    [{ task: "HTPR-9", minutes: 5 }, 404, "Task not found or access denied"],
    [{ task: "HTPR-1", minutes: "5", date: 1 }, 400, "minutes must be an integer from 1 to 1440"],
    [{ task: "HTPR-1", minutes: 5, date: null }, 400, "date must be a YYYY-MM-DD string"],
    [{ task: "HTPR-1", minutes: 5, note: 42 }, 400, "note must be a string or null"],
  ]) {
    assert.deepEqual(await timeRoute("log", "POST").call("", body), { status, body: { success: false, error } });
  }
});

test("legacy report queries ignore malformed filters and reject ids past the database range", async () => {
  for (const [query, expected] of [
    ["", {}],
    ["?board=15&user=me&running=TRUE&team=%20team-1%20&task=HTPR-1", { boardId: 15, filterUserId: 6, runningOnly: true, teamId: "team-1", taskId: 42 }],
    ["?board=abc&user=-1&running=yes&team=&from=junk&to=", { runningOnly: false }],
    ["?from=2026-12-01", { from: new Date("2026-12-01") }],
  ]) {
    const report = timeRoute("report", "GET");
    const { status, body } = await report.call(query);
    assert.equal(status, 200, JSON.stringify(body));
    const filters = report.calls[0][1];
    for (const key of ["boardId", "filterUserId", "teamId", "taskId", "from", "to"]) assert.deepEqual(filters[key], expected[key], `${query} ${key}`);
    assert.equal(Boolean(filters.runningOnly), Boolean(expected.runningOnly), query);
    assert.deepEqual(timeOperations.report.response.parse(body), body);
  }
  for (const query of ["?board=99999999999", "?board=100000000000000000000", "?user=99999999999"]) {
    assert.equal((await timeRoute("report", "GET").call(query)).status, 400, query);
  }
});

test("legacy agent webhook bodies keep their default action, aliases and statuses", async () => {
  for (const [body, status, action] of [
    [{ agent_id: " self " }, 201, "configure"],
    [{ agent_id: "agent-1", action: null, rotate_secret: true }, 201, "rotate"],
    [{ agent_id: "self", action: "test", client: "old" }, 202, "test"],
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
  const create = await call("POST", "", { project_id: "15", url: " https://a.example/hook ", events: null, client: "old" });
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

test("an unexpected webhook failure propagates to wrapMcpRoute", async () => {
  const failure = new Error("database down");
  await assert.rejects(webhookRoute({ createError: failure }).call("POST", "", { project_id: 15, url: "https://a.example" }), failure);
});
