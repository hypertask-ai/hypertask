const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const SELF_FOLLOW_FLAG = "yper4-651-self-follow-quiet";

function gate(values) {
  const started = [];
  const names = Object.keys(values);
  let release;
  const ready = new Promise((resolve) => { release = resolve; });
  const timer = setTimeout(() => release("timeout"), 200);
  timer.unref?.();
  const call = (name) => {
    started.push(name);
    if (started.length === names.length) { clearTimeout(timer); release(null); }
    return ready.then((outcome) => {
      if (outcome === "timeout") throw new Error(`not parallel: ${started.join(",")}`);
      return values[name];
    });
  };
  return { started, call };
}

const val = (v) => (typeof v === "function" ? v() : v);
const args = { userId: 5, taskId: 4, mentionById: 7 };

function loadFollower(o = {}) {
  const calls = [];
  const db = {
    task: { findUnique: async () => o.task ?? { userId: 1, projectId: 9, agentId: null } },
    agent: { findFirst: async () => val(o.agent) ?? null },
    assignees: { findFirst: async () => val(o.assignee) ?? null },
    follower: {
      findFirst: async () => val(o.follower) ?? null,
      create: async () => ({ id: 2, task: { projectId: 9, title: "Task", uniqueIndex: 3 } }),
    },
    subscribedDevices: { findMany: async () => { calls.push("devices"); return (await val(o.devices)) ?? []; } },
    user: { findFirst: async () => { calls.push("user"); return await val(o.mentionedBy); } },
  };
  const { createFollowerService } = loadModule("src/utils/controllers/followers/createFollowerService.ts", {
    "@/lib/prisma": { default: db },
    "@/utils/controllers/tasks/getSharedTask": { checkIfBoardMember: async () => (await val(o.boardAccess)) ?? 200 },
    "@/utils/controllers/FCM": { sendDataNewCommentFCM: async () => {} },
    "@/utils/controllers/notifications/creation-service/check-reminder_create-notification": { default: async () => { calls.push("notification"); return null; } },
    "@/utils/controllers/notifications/createAgentMentionNotification": { createAgentMentionNotification: async () => { calls.push("mention"); } },
    "@/lib/flags": stubFlags({ [SELF_FOLLOW_FLAG]: async () => { calls.push("flags"); return (await val(o.flagsEnabled)) ?? false; } }),
    "@/lib/flags/definitions/yper4-651-self-follow-quiet": { YPER4_651_SELF_FOLLOW_QUIET_FLAG: SELF_FOLLOW_FLAG },
  });
  return { run: createFollowerService, calls };
}

test("createFollower starts precondition reads in parallel and keeps precedence", async () => {
  const g = gate({ assignees: { id: 1 }, boardAccess: 201, follower: { id: 2 } });
  const first = loadFollower({ assignee: () => g.call("assignees"), boardAccess: () => g.call("boardAccess"), follower: () => g.call("follower") });
  assert.deepEqual(await first.run(args), { status: 201, body: "User/Agent exists as an assignee." });
  assert.deepEqual(g.started, ["assignees", "boardAccess", "follower"]);
  const run = (o) => loadFollower(o).run(args);
  assert.deepEqual(await run({ boardAccess: 201, follower: { id: 2 } }), { status: 403, body: { message: "User does not belong in this board." } });
  assert.deepEqual(await run({ boardAccess: 404, follower: { id: 2 } }), { status: 404, body: { message: "Board not found." } });
  assert.deepEqual(await run({ follower: { id: 2 } }), { status: 201, body: "User/Agent is already a follower." });
});

test("createFollower skips agent devices reads and overlaps human follow reads", async () => {
  const agentRun = loadFollower({ agent: { id: "a1", userId: 5 }, boardAccess: 200 });
  const agentResult = await agentRun.run({ ...args, agentId: "a1" });
  assert.equal(agentResult.status, 200);
  assert.equal(agentRun.calls.includes("devices"), false);
  assert.equal(agentRun.calls.includes("user"), false);
  assert.equal(agentRun.calls.includes("mention"), true);
  const h = gate({ devices: [], user: { id: 7 }, flags: false });
  const humanRun = loadFollower({ devices: () => h.call("devices"), mentionedBy: () => h.call("user"), flagsEnabled: () => h.call("flags") });
  const humanResult = await humanRun.run({ ...args, mentionById: 5 });
  assert.equal(humanResult.status, 200);
  assert.deepEqual(h.started, ["devices", "user", "flags"]);
  assert.equal(humanRun.calls.includes("notification"), true);
});

test("spawnNextRecurrence joins task loads and overlaps section, label, assignee and due work", async () => {
  const reads = gate({ sections: [{ id: 9, section_title: "Todo", isDone: false }], labels: [{ id: 3 }] });
  const writes = gate({ assignees: null, due: null });
  let findUniqueArgs;
  const db = {
    task: {
      findUnique: async (a) => { findUniqueArgs = a; return { id: 4, recurrence: "daily", title: "T", userId: 1, projectId: 9, description_: { content: "" }, priority: null, estimate: null, taskLabels: [{ labelId: 3 }], assignees: [{ userId: 1, agentId: null }], project: { uniqueIdentifier: "TASK" }, dueDate: null, startDate: null }; },
      updateMany: async () => ({ count: 1 }),
    },
    section: { findMany: async () => reads.call("sections") },
    label: { findMany: async () => reads.call("labels") },
    assignees: { createMany: async () => writes.call("assignees") },
  };
  const { spawnNextRecurrence } = loadModule("src/utils/controllers/tasks/spawnRecurrence.ts", {
    "@/lib/prisma": { default: db },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false },
    "@/lib/planLimitNotifications": { notifyPlanLimitOwner: async () => {} },
    "./createTaskCore": { createTaskCore: async () => ({ task: { id: 99 } }) },
    "@/lib/recurrence": { isRecurrenceRule: () => true, nextOccurrence: () => new Date("2026-01-02T00:00:00Z") },
    "@/lib/mcp/boards/columnRole": { columnRoleFor: (s) => (s.isDone ? "done" : "todo") },
    "@/lib/realtime/server": { broadcastBoardChange: () => {} },
    "@/utils/controllers/tasks/duedateQueue": { scheduleDueDateJob: async () => writes.call("due") },
  });
  assert.equal(await spawnNextRecurrence(4, null, 1), 99);
  assert.equal(findUniqueArgs.relationLoadStrategy, "join");
  assert.deepEqual(reads.started, ["sections", "labels"]);
  assert.deepEqual(writes.started, ["assignees", "due"]);
});
