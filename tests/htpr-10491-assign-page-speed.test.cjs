const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
const settle = () => new Promise((resolve) => setImmediate(resolve));
const waitFor = async (check, count) => {
  for (let i = 0; i < 100 && check() < count; i += 1) await settle();
};

function assignHarness({ matching, created, gated }) {
  const started = [];
  const state = { devices: [], agentFindUnique: 0 };
  const gates = {
    activity: deferred(),
    notify: deferred(),
    agent: deferred(),
    board: deferred(),
  };
  const run = (name, value, fallback) => {
    started.push(name);
    return gated ? gates[name].promise : Promise.resolve(fallback);
  };
  const tx = {
    assignees: {
      findFirst: async () => null,
      findMany: async () => [],
      create: async () => created,
    },
    task: { findUnique: async () => ({ projectId: 15, sectionId: 1, status: "Normal" }) },
    follower: { findFirst: async () => null, delete: async () => {} },
  };
  const prisma = {
    task: {
      findUnique: async () => ({
        id: 42,
        projectId: 15,
        sectionId: 1,
        uniqueIndex: 10491,
        title: "Assign task",
        ticketNumber: "HTPR-10491",
      }),
    },
    assignees: {
      findMany: async () => matching,
    },
    subscribedDevices: {
      findMany: async (args) => {
        state.devices.push(args);
        return [];
      },
    },
    agent: {
      findUnique: async () => {
        state.agentFindUnique += 1;
        return { displayName: "Queried Agent" };
      },
    },
    $transaction: async (callback) => callback(tx),
  };
  const loaded = loadModule("src/utils/controllers/assignees/assign.ts", {
    "@/lib/identity": { userIdSchema: { parse: (value) => value } },
    "../FCM": { sendDataNewCommentFCM: async () => {} },
    "@/lib/prisma": { default: prisma },
    "@/lib/flags": { HTPR_11154_MERGE_ASSIGNEE_REMOVERS_FLAG: "htpr-11154-merge-assignee-removers", ...stubFlags({ "htpr-11154-merge-assignee-removers": true }) },
    "../activities/createAssignedActivity": {
      default: (...args) => run("activity", args[0], 77),
      assignmentActivityUserSelect: {},
    },
    "../notifications/creation-service/check-reminder_create-notification": {
      default: (...args) => run("notify", args, true),
    },
    "../notifications/agentActionRecipients": {
      shouldSkipSelfAssign: (userId, currentId, agentAssignerId) => !agentAssignerId && userId === currentId,
    },
    "../notifications/sendAssignEmail": { sendAssignEmail: () => {} },
    "@/utils": { taskBaseUri: "https://app.example/" },
    "@/utils/controllers/agents/boardMembers": { isAgentOnBoard: async () => true },
    "@/lib/mcp/tasks/services": { validateProjectMemberIds: async () => ({ invalidIds: [] }) },
    "@/lib/agents/publicAgent": { publicAgentSelect: {} },
    "@/lib/agents/visibility": { boardAgentVisibilityWhere: () => ({}) },
    "@/lib/agentWebhooks/outbox": {
      persistAgentRunTriggerWebhooks: async () => [],
      persistAgentWebhookEvent: async () => null,
      publishAgentWebhookDeliveries: (...args) => run("agent", args, undefined),
    },
    "@/lib/mcp/webhooks/outbox": {
      persistBoardWebhookEvent: async () => ["board-delivery"],
      publishBoardWebhookDeliveries: (...args) => run("board", args, undefined),
    },
    "@/lib/mcp/tasks/agentMutationFence": {
      AgentMutationLeaseConflictError: class extends Error {},
      assertAgentAssignmentChangeAllowed: async () => {},
      cancelAgentMutationLeaseForHumanOverride: async () => {},
    },
  });
  return { loaded, state, started, gates };
}

const userActor = { id: 6, displayName: "Owner", email: "owner@example.com" };

test("HTPR-10491: assigneesAssign skips subscribed device reads when unassigning or self-assigning", async () => {
  const unassign = assignHarness({ matching: [], created: null, gated: false });
  const removed = await unassign.loaded.default(userActor, 9, 42, undefined, undefined, { intent: "unassign" });
  assert.equal(removed.status, 200);
  assert.equal(removed.json.assignmentOutcome, "already-unassigned");
  assert.equal(unassign.state.devices.length, 0);

  const selfAssign = assignHarness({
    matching: [],
    created: {
      id: 55,
      user: { displayName: "Owner", email: "owner@example.com" },
      agent: null,
      agentAssigner: null,
    },
    gated: false,
  });
  const assigned = await selfAssign.loaded.default(userActor, 6, 42, undefined, undefined, { intent: "assign" });
  assert.equal(assigned.status, 200);
  assert.equal(assigned.json.assignmentOutcome, "created");
  assert.equal(selfAssign.state.devices.length, 0);
});

test("HTPR-10491: assigneesAssign starts all assign side effects together and reuses the assigner display name", async () => {
  const harness = assignHarness({
    matching: [],
    created: {
      id: 55,
      user: { displayName: "Target", email: "target@example.com" },
      agent: null,
      agentAssigner: {
        id: "agent-manager",
        userId: 2,
        photoURL: null,
        displayName: "Manager Agent",
      },
    },
    gated: true,
  });
  const pending = harness.loaded.default(userActor, 9, 42, undefined, "agent-manager", { intent: "assign" });
  await waitFor(() => harness.started.length, 4);
  assert.deepEqual([...harness.started].sort(), ["activity", "agent", "board", "notify"]);
  harness.gates.activity.resolve(77);
  harness.gates.notify.resolve(true);
  harness.gates.agent.resolve(undefined);
  harness.gates.board.resolve(undefined);
  const result = await pending;
  assert.equal(result.status, 200);
  assert.equal(result.json.assignmentOutcome, "created");
  assert.deepEqual(result.json.activityCommentIds, [77]);
  assert.equal(harness.state.agentFindUnique, 0);
});

test("HTPR-10491: updatePage overlaps the snapshot write and page update inside its transaction", async () => {
  const started = [];
  const gates = { snapshot: deferred(), update: deferred() };
  const current = {
    id: 5,
    projectId: 15,
    archived: false,
    version: 3,
    title: "Old",
    contentHtml: "<p>Old</p>",
    contentText: "Old",
  };
  const updated = { ...current, title: "New", version: 4 };
  let findUniqueCalls = 0;
  const tx = {
    $queryRaw: async () => [],
    page: {
      findUnique: async () => {
        findUniqueCalls += 1;
        return current;
      },
      updateManyAndReturn: async () => {
        started.push("update");
        return gates.update.promise;
      },
    },
    docVersion: {
      create: async () => {
        started.push("snapshot");
        return gates.snapshot.promise;
      },
    },
  };
  const prisma = {
    $transaction: async (callback) => callback(tx),
  };
  const service = loadModule("src/utils/controllers/pages/pageService.ts", {
    "@prisma/client": { Prisma: {} },
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/utils/controllers/turbopuffer/turbopufferHelper": {
      convertToPlain: (value) => value,
      deletePageFromTurbopuffer: async () => {},
      upsertPageToTurbopuffer: async () => {},
    },
    "@/utils/helperFunctions/markdownToHtml": { markdownToHtml: (value) => value },
    "@/utils/helperFunctions/sanitizeRichHtml": { sanitizeRichHtml: (value) => value },
    "./htmlCanvas": {
      decodeHtmlCanvas: () => null,
      extractCanvasText: () => "",
      wrapHtmlCanvas: (value) => value,
    },
  });
  const pending = service.updatePage({ id: 5, title: "New", userId: 6, note: "rename" });
  await waitFor(() => started.length, 2);
  assert.deepEqual([...started].sort(), ["snapshot", "update"]);
  gates.snapshot.resolve({ id: 1 });
  gates.update.resolve([updated]);
  const result = await pending;
  assert.equal(findUniqueCalls, 1);
  assert.equal(result.title, "New");
  assert.equal(result.version, 4);
});
