const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const actor = { id: 6, displayName: "Owner", email: "owner@example.com" };
const task = { id: 42, projectId: 15, sectionId: 1, uniqueIndex: 10563, title: "Assign task", ticketNumber: "HTPR-10563" };
const stubs = (prisma) => ({
  "@/lib/identity": { userIdSchema: { parse: (value) => value } },
  "../FCM": { sendDataNewCommentFCM: async () => {} },
  "@/lib/prisma": { default: prisma },
  "@/lib/flags": { HTPR_11154_MERGE_ASSIGNEE_REMOVERS_FLAG: "htpr-11154-merge-assignee-removers", ...stubFlags({ "htpr-11154-merge-assignee-removers": true }) },
  "../activities/createAssignedActivity": { default: async () => 77, assignmentActivityUserSelect: {} },
  "../notifications/creation-service/check-reminder_create-notification": { default: async () => null },
  "../notifications/agentActionRecipients": { shouldSkipSelfAssign: () => false },
  "../notifications/sendAssignEmail": { sendAssignEmail: () => {} },
  "@/utils": { taskBaseUri: "https://app.example/" },
  "@/utils/controllers/agents/boardMembers": { isAgentOnBoard: async () => true },
  "@/lib/mcp/tasks/services": { validateProjectMemberIds: async () => ({ invalidIds: [] }) },
  "@/lib/agents/publicAgent": { publicAgentSelect: {} },
  "@/lib/agents/visibility": { boardAgentVisibilityWhere: () => ({}) },
  "@/lib/agentWebhooks/outbox": {
    persistAgentRunTriggerWebhooks: async () => [],
    persistAgentWebhookEvent: async () => null,
    publishAgentWebhookDeliveries: async () => {},
  },
  "@/lib/mcp/webhooks/outbox": {
    persistBoardWebhookEvent: async () => [],
    publishBoardWebhookDeliveries: async () => {},
  },
  "@/lib/mcp/tasks/agentMutationFence": {
    AgentMutationLeaseConflictError: class extends Error {},
    assertAgentAssignmentChangeAllowed: async () => {},
    cancelAgentMutationLeaseForHumanOverride: async () => {},
  },
});

function assignHarness({ created, txSectionId = 1 } = {}) {
  const queries = { matching: [], devices: [], creates: [], final: [] };
  const tx = {
    assignees: {
      findFirst: async () => null,
      create: async (args) => { queries.creates.push(args); return created; },
    },
    task: { findUnique: async () => ({ projectId: 15, sectionId: txSectionId, status: "Normal" }) },
    follower: { findFirst: async () => null },
  };
  const prisma = {
    task: { findUnique: async () => task },
    assignees: {
      findMany: async (args) => {
        (args.include?.user === true ? queries.final : queries.matching).push(args);
        return [];
      },
    },
    subscribedDevices: {
      findMany: async (args) => { queries.devices.push(args); return []; },
    },
    $transaction: async (callback) => callback(tx),
  };
  return { loaded: loadModule("src/utils/controllers/assignees/assign.ts", stubs(prisma)), queries };
}

test("HTPR-10563: assigneesAssign joins matching lookup, device lookup, create and final reload", async () => {
  const h = assignHarness({ created: { id: 55, user: { displayName: "Target", email: "target@example.com" }, agent: null, agentAssigner: null } });
  const result = await h.loaded.default(actor, 9, 42, undefined, undefined, { intent: "assign" });
  assert.equal(result.status, 200);
  assert.equal(result.json.assignmentOutcome, "created");
  assert.equal(h.queries.matching[0].relationLoadStrategy, "join");
  assert.equal(h.queries.devices[0].relationLoadStrategy, "join");
  assert.equal(h.queries.creates[0].relationLoadStrategy, "join");
  assert.equal(h.queries.final.length, 1);
  assert.equal(h.queries.final[0].relationLoadStrategy, "join");
});

test("HTPR-10563: assigneesAssign skips the final assignee reload on a stale-task conflict", async () => {
  const h = assignHarness({ txSectionId: 99 });
  const result = await h.loaded.default(actor, 9, 42, undefined, undefined, { intent: "assign", expectedProjectId: 15, expectedSectionId: 1 });
  assert.equal(result.status, 409);
  assert.equal(result.json.assignmentOutcome, "stale-task");
  assert.equal(h.queries.matching.length, 1);
  assert.equal(h.queries.final.length, 0);
  assert.equal(h.queries.creates.length, 0);
});

test("HTPR-10563: clearHumanAssignees joins transactional assignee reads and device reads", async () => {
  const txAssignees = [];
  const devices = [];
  const removedRow = { id: 3, userId: actor.id, agentId: null, user: { id: actor.id, displayName: "Owner", email: "owner@example.com" }, agent: null, agentAssigner: null };
  const tx = {
    assignees: {
      findMany: async (args) => { txAssignees.push(args); return args.where.agentId === null ? [removedRow] : []; },
      ["deleteMany"]: async () => ({ count: 1 }),
    },
    notification: { ["deleteMany"]: async () => ({ count: 1 }) },
  };
  const prisma = {
    task: { findUnique: async () => task },
    subscribedDevices: { findMany: async (args) => { devices.push(args); return []; } },
    $transaction: async (callback) => callback(tx),
  };
  const { clearHumanAssignees } = loadModule("src/utils/controllers/assignees/assign.ts", stubs(prisma));
  const result = await clearHumanAssignees(actor, 42);
  assert.equal(result.status, 200);
  assert.equal(txAssignees.length, 2);
  assert.equal(txAssignees[0].relationLoadStrategy, "join");
  assert.equal(txAssignees[1].relationLoadStrategy, "join");
  assert.equal(devices.length, 1);
  assert.equal(devices[0].relationLoadStrategy, "join");
});
