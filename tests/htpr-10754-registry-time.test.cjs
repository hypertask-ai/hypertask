const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const options = { cache: new Map() };
const { timeOperations } = loadModule("src/lib/mcp/registry/time.ts", {}, options);
const time = loadModule("src/lib/mcp-server/validations/time.validation.ts", {}, options);

const auth = { user: { id: 6 }, agentId: "agent-1", teamScope: null };
const startedAt = new Date("2026-12-01T09:00:00.000Z");
const entry = { id: 17, taskId: 42, userId: 6, note: null, startedAt, endedAt: startedAt, pausedAt: null };

function timeRoute(name, method) {
  const calls = [];
  const record = (result) => async (...args) => calls.push(args) && result;
  const route = loadModule(`src/lib/mcp/operations/time/${name}/operation.ts`, {
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      checkMcpRouteRateLimit: async () => null,
      validateMcpRouteAuth: async () => auth,
    },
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
  const tool = timeOperations.log.request.shape;
  const rest = timeOperations.log.restRequest.shape;
  assert.equal(rest.task, timeOperations.start.request.shape.task);
  assert.equal(tool.minutes.unwrap(), rest.minutes);
  assert.equal(rest.date, tool.date);
  assert.equal(rest.note, tool.note);
});

test("legacy time bodies with padding, unknown fields and odd timezones still work", async () => {
  const started = await timeRoute("start", "POST").call("", { task: " HTPR-1 ", client: "old" });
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
    [{ task: 42, minutes: 5 }, 400, "task must be a task ID, unique index, or ticket ID"],
    [{ task: "HTPR-9", minutes: 5 }, 404, "Task not found or access denied"],
    [{ task: "HTPR-1", minutes: "5", date: 1 }, 400, "minutes must be an integer from 1 to 1440"],
    [{ task: "HTPR-1", minutes: 5, date: null }, 400, "date must be a YYYY-MM-DD string"],
    [{ task: "HTPR-1", minutes: 5, note: 42 }, 400, "note must be a string or null"],
  ]) {
    assert.deepEqual(await timeRoute("log", "POST").call("", body), { status, body: { success: false, error } });
  }
});

test("report queries apply valid filters and reject blank ones and ids past the database range", async () => {
  for (const [query, expected] of [
    ["?board=15&user=me&running=TRUE&team=%200b7e6a52-3c1d-4f7a-9a51-6f0f3f1c2d4e%20&task=HTPR-1", { boardId: 15, filterUserId: 6, runningOnly: true, teamId: "0b7e6a52-3c1d-4f7a-9a51-6f0f3f1c2d4e", taskId: 42 }],
    ["", {}],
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
  for (const query of ["?board=99999999999", "?user=99999999999", "?board=", "?user=", "?running=", "?team=", "?from=", "?to="]) {
    assert.equal((await timeRoute("report", "GET").call(query)).status, 400, query);
  }
});
