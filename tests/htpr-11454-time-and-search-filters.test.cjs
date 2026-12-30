const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { fixture } = require("./helpers/agent-board-scope.cjs");
const { load } = require("./task-route-loader.cjs");

const OPS = "src/lib/mcp/operations";

function reader(GET, path, params) {
  return async (query) => {
    const response = await GET(new NextRequest(`http://localhost/api/mcp/${path}?${query}`), { params: Promise.resolve(params) });
    return { status: response.status, body: await response.json() };
  };
}

async function assertRefused(read, field, values) {
  for (const value of values) {
    const { status, body } = await read(`${field}=${encodeURIComponent(value)}`);
    assert.equal(status, 400, `${field}=${value}`);
    assert.match(body.message ?? body.error, new RegExp(`^${field} `), `${field}=${value}`);
    if (body.field) assert.deepEqual([body.code, body.field], ["invalid_field", field]);
  }
}

function timeReport() {
  const reads = [];
  const { GET } = fixture().load(`${OPS}/time/report/operation.ts`, {
    "@/lib/timeTracking": { listReport: async (_userId, filters) => (reads.push(filters), []) },
  });
  return { read: reader(GET, "time/report"), reads };
}

const BAD_TIME_FILTERS = [
  ["from", ["last week", "31/12/2026", "garbage", "2026-02-30", "2026"]],
  ["to", ["last week", "31/12/2026"]],
  ["board", ["15x", "HTPR", "0", "-1", "1.5", "2147483648"]],
  ["user", ["abc", "0", "6x", "2147483648"]],
];

test("the time report refuses a bad filter instead of returning every row", async () => {
  const { read, reads } = timeReport();
  for (const [field, values] of [...BAD_TIME_FILTERS, ["running", ["maybe", "yes", "constructor"]]]) await assertRefused(read, field, values);
  const { body } = await read("from=last+week");
  assert.deepEqual([body.code, body.field, body.status], ["invalid_field", "from", 400]);
  assert.deepEqual(reads, []);
});

test("the time report applies valid filters", async () => {
  const { read, reads } = timeReport();
  assert.equal((await read("board=15&user=me&from=2026-12-01&to=2026-12-02T10:00:00Z&running=false")).status, 200);
  const { boardId, filterUserId, from, to, runningOnly } = reads[0];
  assert.deepEqual({ boardId, filterUserId, from, to, runningOnly }, {
    boardId: 15, filterUserId: 6, from: new Date("2026-12-01"), to: new Date("2026-12-02T10:00:00Z"), runningOnly: false,
  });
});

test("the MCP time report passes the refusal on to the caller", async () => {
  const { read, reads } = timeReport();
  const { TimeService } = load("src/lib/mcp-server/lib/services/time.service.ts");
  const { TimeBaseSchema } = load("src/lib/mcp-server/validations/time.validation.ts");
  const service = new TimeService({
    makeRequest: async (path) => {
      const { status, body } = await read(path.split("?")[1] ?? "");
      if (status !== 200) throw Object.assign(new Error(body.detail), { field: body.field });
      return body;
    },
  });
  for (const [field, values] of BAD_TIME_FILTERS) {
    for (const value of values) await assert.rejects(service.report({ [field]: value }), { field }, `${field}=${value}`);
  }
  assert.equal(TimeBaseSchema.safeParse({ action: "report", running: "maybe" }).success, false);
  assert.deepEqual(reads, []);
  assert.equal((await service.report({ board: 15, running: true })).success, true);
  assert.deepEqual([reads[0].boardId, reads[0].runningOnly], [15, true]);
});

function taskSearch(matchCount) {
  const f = fixture();
  const ids = Array.from({ length: matchCount }, (_, index) => 1001 + index);
  f.tasks.push(...ids.map((id) => ({
    ...f.tasks[0], id, uniqueIndex: id, ticketNumber: `HTPR-${id}`,
    sectionId: id <= 1002 ? 4389 : 15, priority: { priority_index: id <= 1003 ? 1 : 3 },
  })));
  const { GET } = f.load(`${OPS}/tasks/search/operation.ts`, {
    "@/utils/controllers/search/document": { turbopufferSearchTaskIds: async ({ perPage }) => ids.slice(0, perPage) },
    "@/lib/search/serverOperators": { parseSearchWithChipNames: async (text) => ({ text, filters: {} }) },
    "@/lib/search/rankedWhere": {},
    "@/lib/mcp/agents": { mcpVisibleAgentSelect: () => ({}), mapVisibleMcpAgent: () => null },
  });
  const read = reader(GET, "tasks/search");
  return { ids, read: (query) => read(`q=scope&${query}`) };
}

async function everyPage(read, limit) {
  const seen = [];
  let cursor = null;
  do {
    const { status, body } = await read(`limit=${limit}${cursor ? `&cursor=${cursor}` : ""}`);
    assert.equal(status, 200, JSON.stringify(body));
    seen.push(...body.tasks.map(({ id }) => id));
    cursor = body.nextCursor;
  } while (cursor);
  return seen;
}

test("task search returns only the requested section", async () => {
  const { read } = taskSearch(6);
  const { status, body } = await read("section_id=4389");
  assert.equal(status, 200);
  assert.deepEqual([body.tasks.map(({ id }) => id), body.total], [[1001, 1002], 2]);
  await assertRefused(read, "section_id", ["zz", "-1", "0", "99999999999"]);
});

for (const [matchCount, total, partial] of [[30, 30, undefined], [100, 100, undefined], [120, 100, true]]) {
  test(`${matchCount} matches report ${total} at every page size and page to the end`, async () => {
    const { ids, read } = taskSearch(matchCount);
    for (const limit of [1, 2, 10, 50]) {
      const { body } = await read(`limit=${limit}`);
      assert.deepEqual([body.total, body.partial, body.tasks.length], [total, partial, Math.min(limit, total)], `limit=${limit}`);
    }
    for (const limit of [1, 7]) assert.deepEqual(await everyPage(read, limit), ids.slice(0, total), `limit=${limit}`);
  });
}

test("task search matches priority in any case and refuses unknown filter values", async () => {
  const { read } = taskSearch(6);
  for (const priority of ["urgent", "Urgent", "URGENT"]) {
    assert.deepEqual((await read(`priority=${priority}`)).body.tasks.map(({ id }) => id), [1001, 1002, 1003], priority);
  }
  await assertRefused(read, "priority", ["bogus"]);
  assert.deepEqual((await read("priority=bogus")).body.allowed_values, ["None", "Urgent", "High", "Medium", "Low"]);
  await assertRefused(read, "has_due_date", ["yes", "maybe", "1"]);
  assert.equal((await read("has_due_date=true")).body.total, 0);
});

function boardList(resource) {
  const f = fixture();
  f.prisma.task.groupBy = async () => [];
  const { GET } = f.load(`${OPS}/projects/[projectId]/${resource}/operation.ts`, {
    "@/lib/mcp/tasks/services": { validateProjectAccess: async () => ({ error: null }) },
    "@/lib/mcp/sections/services": { createSection: async () => ({}) },
    "@/lib/mcp/agents/scopes": { requireRole: async () => null },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
  });
  return reader(GET, `projects/15/${resource}`, { projectId: "15" });
}

test("search, sections and labels refuse an unknown field and list the known ones", async () => {
  for (const [read, known] of [[taskSearch(1).read, "id,title,ticket"], [boardList("sections"), "id,section_title"], [boardList("labels"), "id,name"]]) {
    await assertRefused(read, "fields", ["bogus", "id,bogus"]);
    assert.ok((await read("fields=bogus")).body.allowed_values.includes("id"));
    assert.equal((await read(`fields=${known}`)).status, 200, known);
  }
});

test("the MCP section list keeps its computed role out of the REST fields", async () => {
  const { SectionService } = load("src/lib/mcp-server/lib/services/section.service.ts");
  const paths = [];
  const service = new SectionService({ makeRequest: async (path) => (paths.push(path), { success: true, sections: [] }) });
  await service.manageSection({ action: "list", project_id: 15, fields: "id,role" }, { roleEnabled: true });
  assert.equal(new URLSearchParams(paths[0].split("?")[1]).get("fields"), "id,section_title,isDone");
});

test("labels, my tasks and next tasks refuse a limit outside 1 to 100", async () => {
  const mine = fixture().load("src/app/api/mcp/tasks/mine/route.ts", {
    "@/lib/mcp/tasks/myTasksSummary": {
      getMyTasksSummary: async ({ limit }) => ({ success: true, limit }), MY_TASKS_DEFAULT_LIMIT: 50, MY_TASKS_MAX_LIMIT: 100,
    },
  });
  const next = reader(fixture().load(`${OPS}/tasks/next/operation.ts`, {
    "@/utils/controllers/notifications/inboxZero": { loadDoneTitlesByProject: async () => new Map() },
  }).GET, "tasks/next");
  const readMine = reader(mine.GET, "tasks/mine");
  const readLabels = boardList("labels");
  for (const read of [readLabels, readMine, (query) => next(`project_id=15&${query}`)]) {
    await assertRefused(read, "limit", ["0", "-1", "abc", "101", "9999"]);
  }
  assert.equal((await readLabels("limit=100")).status, 200);
  assert.deepEqual([(await readMine("limit=100")).body.limit, (await readMine("")).body.limit], [100, 50]);
});
