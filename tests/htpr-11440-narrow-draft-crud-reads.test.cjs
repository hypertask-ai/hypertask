const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { load } = require("./task-route-loader.cjs");

const USER_ID = 6;
const TEAM_SCOPE = { teamId: "team-1" };

function setup({ draft = {}, project = {}, missing = false, agentId = null, teamScope = null, enforced = false, taskAccess = true } = {}) {
  const calls = { find: [], access: [], update: [], remove: [], crashes: [] };
  const row = {
    id: 1, taskId: 42, userId: USER_ID, type: "Comment", content: "Old", updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    task: { projectId: 15, ticketNumber: "B-1", project: { ownerId: USER_ID, members: [], ...project } },
    ...draft,
  };
  const prisma = {
    drafts: {
      findUnique: async args => { calls.find.push(args); return missing ? null : row; },
      update: async args => {
        calls.update.push(args);
        return { ...row, ...args.data, task: { ticketNumber: "B-1" }, user: { id: USER_ID, email: "a@b.test", displayName: "User" } };
      },
      delete: async args => { calls.remove.push(args); return row; },
    },
  };
  const { PATCH, DELETE } = load("src/lib/mcp/operations/drafts/[draft_id]/operation.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: fn => fn,
      validateMcpRouteAuth: async () => ({ user: { id: USER_ID }, agentId, teamScope }),
      checkMcpRouteRateLimit: async () => null,
    },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (_request, error) => calls.crashes.push(error) },
    "@/lib/auth/agentScope": { agentScopeEnforced: () => enforced, recordAgentBoardScopeMiss: () => {} },
    "@/utils/controllers/tasks/assertTaskAccess": {
      userCanAccessTask: async (...args) => { calls.access.push(args); return taskAccess; },
    },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
  });
  const run = async method => {
    const request = new NextRequest("http://localhost/api/mcp/drafts/1", {
      method,
      ...(method === "PATCH" ? { headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "New" }) } : {}),
    });
    const response = await { PATCH, DELETE }[method](request, { params: Promise.resolve({ draft_id: "1" }) });
    assert.deepEqual(calls.crashes, []);
    return { status: response.status, body: await response.json() };
  };
  return { calls, run };
}

const writes = calls => calls.update.length + calls.remove.length;

for (const method of ["PATCH", "DELETE"]) {
  test(`${method} looks up only the task fields and membership it needs`, async () => {
    const { calls, run } = setup({ project: { ownerId: 99, members: [{ userId: USER_ID }] } });
    const { status, body } = await run(method);
    assert.equal(status, 200);
    assert.equal(writes(calls), 1);
    assert.deepEqual(calls.find, [{
      where: { id: 1 },
      include: {
        task: {
          select: {
            projectId: true,
            ticketNumber: true,
            project: {
              select: {
                ownerId: true,
                members: { where: { userId: USER_ID }, select: { userId: true }, take: 1 },
              },
            },
          },
        },
      },
      relationLoadStrategy: "join",
    }]);
    assert.equal(calls.access.length, 0);
    if (method === "PATCH") {
      const { updatedAt, ...draft } = body.draft;
      assert.ok(updatedAt);
      assert.deepEqual(draft, {
        id: 1, taskId: 42, ticketNumber: "B-1", draftType: "comment", text: "New", status: "Draft",
        createdBy: { id: USER_ID, email: "a@b.test", displayName: "User" },
      });
    }
  });

  for (const [name, agentId, enforced] of [
    ["an enforced agent", "agent-1", true],
    ["an unenforced agent", "agent-1", false],
    ["a person", null, true],
  ]) {
    test(`${method} checks team-scoped task access exactly once for ${name}`, async () => {
      for (const taskAccess of [true, false]) {
        const { calls, run } = setup({ agentId, enforced, teamScope: TEAM_SCOPE, taskAccess });
        assert.equal((await run(method)).status, taskAccess ? 200 : 403);
        assert.deepEqual(calls.access, [[USER_ID, 42, agentId, TEAM_SCOPE]]);
        assert.equal(writes(calls), taskAccess ? 1 : 0);
      }
    });
  }

  test(`${method} keeps its refusals and writes nothing`, async () => {
    const verb = method === "PATCH" ? "update" : "delete";
    const cases = [
      [{ project: { ownerId: 99 } }, 403, { success: false, error: "Permission denied", message: "You do not have access to this task" }],
      [{ draft: { userId: 7 } }, 403, { success: false, error: "Permission denied", message: `You can only ${verb} your own drafts` }],
      [{ missing: true }, 404, { success: false, error: "Draft not found" }],
    ];
    for (const [options, status, body] of cases) {
      const { calls, run } = setup(options);
      assert.deepEqual(await run(method), { status, body });
      assert.equal(writes(calls), 0);
    }
  });
}
