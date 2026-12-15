const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const delay = () => new Promise((resolve) => setTimeout(resolve, 5));

function taskFixture(overrides = {}) {
  return {
    id: 42, projectId: 15, uniqueIndex: 7, title: "Task", pullRequests: [],
    description_: { id: "desc-1", content: "Body" }, Task_Summary: [{ content: "Summary" }],
    agent: null, waitingOnAgent: null, waitingOnAgentId: null, agentId: null, ...overrides,
  };
}

function setup({ task }) {
  const events = [];
  const calls = { findFirst: [], flag: [], scrub: [], attach: [], reactionReads: 0 };
  const reactions = [{ emoji: "thumbsup", count: "1", unified: "1f44d", users: [] }];
  const track = (name, records, value) => async (...args) => {
    if (records) records.push(args);
    events.push(`${name}:start`);
    await delay();
    events.push(`${name}:end`);
    return value;
  };
  const stubs = {
    "@/lib/tasks/sameBoardRelations": { stripForeignTaskRelations: (value) => value },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
    "@prisma/client": require("@prisma/client"),
    "@vercel/functions": { waitUntil: () => {} },
    "@/lib/realtime/server": { broadcastTaskChange: async () => {} },
    "@/lib/prisma": {
      default: {
        task: { findFirst: track("findFirst", calls.findFirst, task) },
        $queryRaw: async () => {
          calls.reactionReads += 1;
          return track("reactions", null, reactions)();
        },
      },
    },
    "@/lib/mcp/tasks/resolveTask": {},
    "@/lib/cycles": { CYCLE_WINDOW_SIZE: 4 },
    "@/lib/pullRequests/taskPullRequests": { refreshTaskPullRequests: async () => [] },
    "@/lib/agents/publicAgent": { publicAgentSelect: {}, sanitizeAgentCredentials: (value) => value },
    "@/lib/flags": {
      isFeatureEnabled: async (key, userId) => {
        calls.flag.push([key, userId]);
        events.push("flag:start");
        return true;
      },
    },
    "@/lib/agents/visibility": { accessibleAgentMembershipWhere: () => ({}), boardAgentVisibilityWhere: () => ({}) },
    "@/utils/controllers/notifications/visibleInboxScope": { visibleUserInboxWhere: () => ({}) },
    "@/lib/tasks/waitingOnActivitySql": { visibleWaitingOnActivity: {} },
    "@/lib/tasks/redactWaitingActivities": { scrubStoredTaskSummary: track("scrub", calls.scrub, "redacted") },
    "@/utils/controllers/tasks/attachAgentStatus": {
      attachAgentStatus: track("attach", calls.attach, [{ id: 42, agentStatus: { online: true } }]),
    },
    "@/lib/flags/definitions/htpr-7339-agent-pulse-dot": { HTPR_7339_AGENT_PULSE_DOT_FLAG: "htpr-7339-agent-pulse-dot" },
    "./loadHelpers": {
      applyDurableAgentAttribution: (value) => value,
      parseDetailSlug: () => ({ projectId: 15, uniqueIndex: 7 }),
      parseProjectSlug: () => 15,
      projectVisibleTaskAgent: (agent) => agent,
      publicWaitingAgent: (agent) => agent,
    },
  };
  return { loaded: loadModule("src/utils/controllers/taskDetail/load.ts", stubs), events, calls, reactions };
}

test("fetchTaskDetail joins relations and runs feature flag and post reads in parallel", async () => {
  const { loaded, events, calls, reactions } = setup({ task: taskFixture() });
  const detail = await loaded.fetchTaskDetail("project-15", 7, 6);
  assert.equal(calls.findFirst[0][0].relationLoadStrategy, "join");
  assert.ok(events.indexOf("flag:start") < events.indexOf("findFirst:end"));
  const starts = ["scrub:start", "reactions:start", "attach:start"].map((name) => events.indexOf(name));
  const ends = ["scrub:end", "reactions:end", "attach:end"].map((name) => events.indexOf(name));
  assert.ok(starts.every((index) => index !== -1) && Math.max(...starts) < Math.min(...ends));
  assert.equal(detail.id, 42);
  assert.equal(detail.Task_Summary[0].content, "redacted");
  assert.deepEqual(detail.description_.reactions, reactions);
  assert.deepEqual(detail.agentStatus, { online: true });
  assert.deepEqual(calls.flag, [["htpr-7339-agent-pulse-dot", 6]]);
  assert.deepEqual(calls.scrub[0], ["Summary", 42, 6, 15]);
  assert.equal(calls.attach[0][0][0].id, 42);
  assert.equal(calls.attach[0][2].projectId, 15);
});

test("fetchTaskDetail returns null without post reads when the task is missing", async () => {
  const { loaded, calls } = setup({ task: null });
  assert.equal(await loaded.fetchTaskDetail("project-15", 7, 6), null);
  assert.equal(calls.findFirst[0][0].relationLoadStrategy, "join");
  assert.deepEqual(calls.scrub, []);
  assert.deepEqual(calls.attach, []);
  assert.equal(calls.reactionReads, 0);
});
