const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { mkdtempSync } = require("node:fs");
const { execFile, spawnSync } = require("node:child_process");
const { promisify } = require("node:util");
const { NextRequest } = require("next/server");
const { fixture, loader, ctx } = require("./htpr-7582-fixtures.cjs");

const root = path.resolve(__dirname, "..");
const bin = path.join(root, ".claude/skills/verify-mcp-api/bin/ht-verify-api");

async function drive(t, { replay = true, refuseChanged = true, removable = true, board, forbidDefault = false, projects = [] } = {}) {
  const tasks = [], keys = new Map(), requests = [], archivedBoards = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture");
    requests.push(`${req.method} ${url.pathname}`);
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : null;
    const reply = (status, json, type = "application/json") => res.writeHead(status, { "content-type": type }).end(JSON.stringify(json));
    if (url.pathname === "/api/mcp/projects") return reply(200, { success: true, projects });
    if (url.pathname === "/api/mcp/projects/create") return reply(200, { success: true, project: { id: 9901, title: body.title, status: "Normal" } });
    if (url.pathname === "/api/mcp/projects/archive") {
      archivedBoards.push(body);
      return reply(200, { success: true });
    }
    if (url.pathname.endsWith("/create")) {
      if (forbidDefault && body.project_id === 7049) return reply(403, { success: false, code: "forbidden" }, "application/problem+json");
      const key = req.headers["idempotency-key"];
      const known = replay ? keys.get(key) : undefined;
      if (known?.raw === raw) return reply(200, { success: true, task: known.task, idempotent_replayed: true });
      if (known && refuseChanged) return reply(422, { success: false, code: "idempotency_key_mismatch" }, "application/problem+json");
      const task = { id: tasks.length + 1, projectId: body.project_id, title: body.title, status: "Normal" };
      tasks.push(task);
      keys.set(key, { raw, task });
      return reply(200, { success: true, task });
    }
    if (url.pathname.endsWith("/delete")) {
      if (removable) tasks.find((task) => task.id === body.task_id).status = "Deleted";
      return reply(200, { success: true });
    }
    const live = tasks.filter((task) => task.status === "Normal");
    const taskId = url.searchParams.get("task_id");
    if (!taskId) return reply(200, { success: true, tasks: live.filter((task) => task.projectId === Number(url.searchParams.get("project_id"))) });
    const found = live.filter((task) => task.id === Number(taskId));
    return found.length ? reply(200, { success: true, tasks: found }) : reply(404, { success: false });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const args = ["drive", "write-idempotency", "--base-url", `http://127.0.0.1:${server.address().port}`, "--out", mkdtempSync(path.join(os.tmpdir(), "htpr-10729-"))];
  const run = await promisify(execFile)(bin, [...args, ...(board === undefined ? [] : ["--board", board])], { env: { ...process.env, HYPERTASKS_JWT_TOKEN: "htpr-10729-token" } })
    .then((result) => ({ ...result, code: 0 }), (error) => error);
  const result = JSON.parse(run.stdout);
  return { code: run.code, error: result.error, failed: result.data.checks.filter((check) => !check.ok).map((check) => check.name), tasks, requests, archivedBoards };
}

test("two creates with one key make one task on the sandbox, which is then deleted", async (t) => {
  const run = await drive(t);
  assert.deepEqual([run.code, run.failed], [0, []]);
  assert.deepEqual(run.tasks.map(({ projectId, status }) => ({ projectId, status })), [{ projectId: 7049, status: "Deleted" }]);
});

test("when default board 7049 returns 403, the drive falls back to an accessible non-production board", async (t) => {
  const run = await drive(t, { forbidDefault: true, projects: [{ id: 15, status: "Normal" }, { id: 8844, status: "Normal" }] });
  assert.deepEqual([run.code, run.failed], [0, []]);
  assert.deepEqual(run.tasks.map(({ projectId, status }) => ({ projectId, status })), [{ projectId: 8844, status: "Deleted" }]);
  assert.deepEqual(run.archivedBoards, []);
});

test("when default board 7049 returns 403 and only production boards exist, the drive creates and deletes a temporary board", async (t) => {
  const run = await drive(t, { forbidDefault: true, projects: [{ id: 15, status: "Normal" }] });
  assert.deepEqual([run.code, run.failed], [0, []]);
  assert.deepEqual(run.tasks.map(({ projectId, status }) => ({ projectId, status })), [{ projectId: 9901, status: "Deleted" }]);
  assert.deepEqual(run.archivedBoards, [{ project_id: 9901, status: "Deleted" }]);
});

test("a server that creates a task for a changed body fails the drive and both tasks are deleted", async (t) => {
  const run = await drive(t, { refuseChanged: false });
  assert.equal(run.code, 1);
  assert.deepEqual(run.failed, ["changed body refused", "board holds one task"]);
  assert.deepEqual(run.tasks.map(({ status }) => status), ["Deleted", "Deleted"]);
});

test("a server that ignores the key fails the drive and every task is deleted", async (t) => {
  const run = await drive(t, { replay: false, board: "8123" });
  assert.equal(run.code, 1);
  assert.deepEqual(run.failed, ["repeat returns the same task", "changed body refused", "board holds one task"]);
  assert.deepEqual(run.tasks.map(({ projectId, status }) => ({ projectId, status })), Array(3).fill({ projectId: 8123, status: "Deleted" }));
});

test("a task that survives cleanup fails the drive", async (t) => {
  assert.deepEqual((await drive(t, { removable: false })).failed, ["temporary task gone"]);
});

for (const board of ["15", "4060", "015", "0", "abc", ""]) {
  test(`board ${JSON.stringify(board)} is refused before any request`, async (t) => {
    const run = await drive(t, { board });
    assert.deepEqual([run.code, run.error.code, run.requests], [2, "usage", []]);
  });
}

test("the desktop readback self-check passes", () => {
  const run = spawnSync("python3", [path.join(root, ".github/scripts/desktop-live-readback.py"), "--self-check"], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

test("unarchiving a snoozed inbox row also ends its reminder and My Tasks snooze", async () => {
  const f = fixture(), synced = [];
  const remindAt = new Date(Date.now() + 3 * 86_400_000);
  f.state.notifications.push({ id: 90, userId: 6, agentId: null, type: "Comment", taskId: 11, projectId: 15, status: "Archive", archivedAt: new Date() });
  f.state.reminders.push(
    { id: 1, userId: 6, taskId: 11, status: "Normal", remindAt },
    { id: 2, userId: 7, taskId: 11, status: "Normal", remindAt },
    { id: 3, userId: 6, taskId: 12, status: "Normal", remindAt },
  );
  const { POST } = loader({ ...f.stubs,
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (run) => run, checkMcpRouteRateLimit: async () => null, validateMcpRouteAuth: async () => ctx({ agentId: null }) },
    "@/lib/mcp/auth": {},
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (_request, error) => { throw error; } },
    "@/utils/controllers/notifications/boardAccess": {},
    "@/utils/controllers/tasks/myTasksSnooze": { syncMyTasksSnoozeFromReminder: async ({ client, ...args }) => synced.push(args) },
  })("src/lib/mcp/operations/inbox/unarchive/operation.ts");
  const response = await POST(new NextRequest("https://app.hypertask.ai/api/mcp/inbox/unarchive", { method: "POST", body: JSON.stringify({ notification_ids: [90] }) }));
  assert.deepEqual(await response.json(), { success: true, unarchived_count: 1 });
  assert.equal(f.state.notifications[0].status, "Normal");
  assert.deepEqual(f.state.reminders.map(({ status }) => status), ["Archive", "Normal", "Normal"]);
  assert.deepEqual(synced, [{ userId: 6, taskIds: [11], snoozeUntil: null }]);
});
