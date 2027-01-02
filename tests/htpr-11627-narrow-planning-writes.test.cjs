const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const PROJECT_ID = 15;
const USER_ID = 6;

const TARGET_DATE = { action: "set_target_date", targetDate: "2026-10-15" };
const MILESTONE = { action: "create_milestone", title: "Launch", targetDate: "2026-09-30" };
const STATUS = { action: "post_status", health: "OnTrack", message: "On schedule" };

function harness({ admin = true } = {}) {
  const events = [];
  const writes = [];
  const write = (name) => async (args) => {
    events.push("write");
    writes.push({ name, args });
    return { id: 1 };
  };
  const prisma = {
    project: {
      findFirst: async () => ({ id: PROJECT_ID, targetDate: null, milestones: [], statusUpdates: [] }),
      update: write("project.update"),
    },
    projectMilestone: {
      create: write("projectMilestone.create"),
      updateMany: async () => {
        events.push("write");
        return { count: 1 };
      },
    },
    projectStatusUpdate: { create: write("projectStatusUpdate.create") },
  };
  const route = loadModule("src/app/api/projects/planning/route.ts", {
    "@/lib/auth/agentScope": {
      agentScopeEnforced: () => false,
      withAgentScopeRequest: (_request, run) => run(),
    },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: USER_ID }) },
    "@/lib/cycleService": {
      getProjectCycleOverview: async () => null,
      setProjectCyclesEnabled: async () => {
        events.push("write");
      },
    },
    "@/lib/flags": stubFlags({ "htpr-11134-with-project-access": true }),
    "@/lib/prisma": { default: prisma },
    "@/lib/realtime/server": { broadcastBoardChange: () => {} },
    "@/utils/controllers/projects/isProjectAdmin": {
      default: async (userId, projectId) => {
        assert.deepEqual([userId, projectId], [USER_ID, PROJECT_ID]);
        events.push("admin");
        return admin;
      },
    },
  });
  const post = (body) =>
    route.POST(
      new NextRequest("https://app.hypertask.ai/api/projects/planning", {
        method: "POST",
        body: JSON.stringify({ projectId: PROJECT_ID, ...body }),
        headers: { "content-type": "application/json" },
      }),
    );
  return { post, events, writes };
}

test("post_status writes without an admin gate and reads admin only for the response", async () => {
  const { post, events } = harness({ admin: false });
  const response = await post(STATUS);
  assert.equal(response.status, 200);
  assert.deepEqual(events, ["write", "admin"]);
  assert.deepEqual(await response.json(), {
    success: true,
    planning: {
      id: PROJECT_ID,
      targetDate: null,
      milestones: [],
      statusUpdates: [],
      canManage: false,
      cycles: null,
    },
  });
});

test("an invalid post_status is rejected without any admin read", async () => {
  const { post, events } = harness();
  const response = await post({ ...STATUS, health: "Unknown" });
  assert.equal(response.status, 400);
  assert.deepEqual(events, []);
});

for (const body of [
  { action: "set_cycles", enabled: true },
  TARGET_DATE,
  MILESTONE,
  { action: "toggle_milestone", milestoneId: "milestone-1", completed: true },
]) {
  test(`${body.action} refuses non-admins before writing and checks admins first`, async () => {
    const member = harness({ admin: false });
    const denied = await member.post(body);
    assert.equal(denied.status, 403);
    assert.deepEqual(await denied.json(), { success: false, error: "Board admin access is required" });
    assert.deepEqual(member.events, ["admin"]);

    const manager = harness();
    assert.equal((await manager.post(body)).status, 200);
    assert.deepEqual(manager.events, ["admin", "write", "admin"]);
  });
}

test("an unknown action still requires admin access before its validation error", async () => {
  assert.equal((await harness({ admin: false }).post({ action: "unknown" })).status, 403);
  assert.equal((await harness().post({ action: "unknown" })).status, 400);
});

for (const [name, body] of [
  ["project.update", TARGET_DATE],
  ["projectMilestone.create", MILESTONE],
  ["projectStatusUpdate.create", STATUS],
]) {
  test(`${name} returns only the id`, async () => {
    const { post, writes } = harness();
    assert.equal((await post(body)).status, 200);
    assert.deepEqual(writes.map((entry) => entry.name), [name]);
    assert.deepEqual(writes[0].args.select, { id: true });
  });
}
