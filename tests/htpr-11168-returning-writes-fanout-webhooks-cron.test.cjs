const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

class InProgressError extends Error {}

function fanout({ claimed = [], stored = null }) {
  const calls = [];
  let delivered;
  const { fanOutCommentNotifications } = loadModule("src/utils/controllers/comments/commentFanout.ts", {
    "./commentNotifications": {
      resolveCommentRecipientUserIds: async () => [],
      createNotificationForComment: async () => {},
      processTaskReferencesFromCommentText: async () => {},
    },
    "./prepareCommentNotifications": { prepareCommentNotifications: async () => {} },
    "./deliverCommentNotifications": {
      deliverCommentNotifications: async (_context, claim, state, keys) => {
        delivered = { claim, state, keys: [...keys] };
        return null;
      },
    },
  });
  const comment = { id: 9, text: "<p>Done</p>" };
  const run = () => fanOutCommentNotifications({
    dependencies: {
      prisma: {
        agentRunActivity: {
          updateManyAndReturn: async (query) => { calls.push(["claim", query]); return claimed; },
          findUnique: async () => { calls.push(["read"]); return stored; },
          updateMany: async () => ({ count: 1 }),
        },
        user: { findFirst: async () => ({ id: 6 }) },
      },
      AgentRunActivityInProgressError: InProgressError,
      getMentionedUserIdsFromCommentText: () => [],
      processMentionsFromCommentText: async () => {},
      idsToSendNotificationsTo: async () => [],
      publishAgentWebhookDeliveries: async () => {},
      publishBoardWebhookDeliveries: async () => {},
      releaseInboundEmailProcessing: async () => {},
    },
    creatorId: 6, creatorIdNum: 6, taskId: 42, ownerId: 6, currentUser: { id: 6 }, agentId: "agent-1",
    processTaskReferences: false,
    agentRunActivity: { id: "activity-1" },
    task: { id: 42, projectId: 15, userId: 6 },
    transactionResult: { comment, webhookDeliveryIds: [], boardWebhookDeliveryIds: [], resolvedDirectReplyUserId: null },
  });
  return { run, calls, comment, delivered: () => delivered };
}

test("comment fanout delivers from the state its claim returned", async () => {
  const attempted = new Date("2026-12-01T00:00:00.000Z");
  const state = {
    commentNotificationDeliveryKeys: ["fcm:7"],
    commentMentionsAttemptedAt: attempted,
    commentFcmAttemptedAt: null,
    commentEmailsAttemptedAt: null,
  };
  const f = fanout({ claimed: [state] });
  assert.equal(await f.run(), f.comment);
  assert.deepEqual(f.calls.map(([name]) => name), ["claim"]);
  assert.deepEqual(Object.keys(f.calls[0][1].select).sort(), Object.keys(state).sort());
  assert.equal(f.delivered().claim.activityId, "activity-1");
  assert.deepEqual([f.delivered().state, f.delivered().keys], [state, ["fcm:7"]]);
});

test("an unclaimed comment fanout returns, refuses or fails by stored state", async () => {
  const done = fanout({ stored: { commentNotificationsCompletedAt: new Date() } });
  assert.equal(await done.run(), done.comment);
  await assert.rejects(fanout({ stored: { commentNotificationsCompletedAt: null } }).run(), InProgressError);
  await assert.rejects(fanout({}).run(), /Run activity comment was not found/);
  assert.equal(done.delivered(), undefined);
});

function trigger({ inserts, updates }) {
  const { persistAgentRunTriggerWebhooks } = loadModule("src/lib/agentWebhooks/outbox.ts", {
    "@/lib/prisma": { default: {} },
    "@/lib/webhooks/credentialScope": { webhookCredentialAllows: async () => true },
    "./queue": { queueAgentWebhookDelivery: async () => {} },
  });
  const calls = [];
  const deliveries = [];
  const write = (name, results) => async ({ data }) => {
    calls.push(name);
    const row = results.shift();
    return row ? [{ stoppedById: null, ...(Array.isArray(data) ? data[0] : data), ...row }] : [];
  };
  const pending = persistAgentRunTriggerWebhooks({
    agentWebhookSubscription: { findUnique: async () => ({
      id: "sub-1", active: true, projectId: null, events: ["comment.mention", "run.created", "run.prompted"],
      agent: { userId: 6, revokedAt: null, members: [{ id: "member-1" }] },
    }) },
    agentWebhookDelivery: { create: async ({ data }) => { deliveries.push(data); return data; } },
    agentRun: { createManyAndReturn: write("insert", inserts), updateManyAndReturn: write("update", updates) },
  }, {
    event: "comment.mention", commentId: 9, commentHtml: "<p>Go</p>", agentId: "agent-1", projectId: 15, taskId: 42, ticketNumber: "HTPR-42", taskTitle: "Ticket",
    actor: { userId: 6, agentId: null, displayName: "Owner" },
  });
  return { calls, deliveries, pending };
}

test("agent runs use the row returned by the insert, the reactivation or either retry", async () => {
  const row = { id: "run-1", agentId: "agent-1", taskId: 42, chatSessionId: null, trigger: "ASSIGNMENT", createdAt: new Date() };
  for (const [inserts, updates, expectedCalls, event] of [
    [[row], [], ["insert"], "run.created"],
    [[null], [row], ["insert", "update"], "run.prompted"],
    [[null, row], [null], ["insert", "update", "insert"], "run.created"],
    [[null, null], [null, row], ["insert", "update", "insert", "update"], "run.prompted"],
  ]) {
    const { calls, deliveries, pending } = trigger({ inserts, updates });
    await pending;
    assert.deepEqual(calls, expectedCalls);
    assert.deepEqual(deliveries.map((delivery) => delivery.event), ["comment.mention", event]);
    assert.deepEqual(deliveries.map((delivery) => delivery.payload.runId), ["run-1", "run-1"]);
  }
});

test("an agent run that never settles fails without a delivery", async () => {
  const { calls, deliveries, pending } = trigger({ inserts: [], updates: [] });
  await assert.rejects(pending, /Agent run changed while recording its interaction/);
  assert.deepEqual([calls, deliveries], [["insert", "update", "insert", "update"], []]);
});

const PICTURES = "https://files.example.com/tasks/attachments/agent-pictures/agent-1/";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

async function saveProfile(write) {
  const uploads = [];
  const deletes = [];
  let reads = 0;
  const { handlePatchAgentRequest } = loadModule("src/lib/mcp/agents/lifecycleRequests.ts", {
    "@/lib/prisma": { default: { agent: {
      findFirst: async () => { reads += 1; return { displayName: "Old", photoURL: `${PICTURES}old.png` }; },
      updateManyAndReturn: write,
    } } },
    "@/lib/flags": stubFlags({ "htpr-9364-agent-self-profile": true }),
    "@/lib/mcp/auth": {
      checkMcpRateLimit: async () => null,
      validateMcpAuth: async () => ({ user: { id: 6, email: "owner@example.com" }, agentId: "agent-1" }),
      managementAgentTokenScope: () => undefined,
    },
    "@/lib/storage/hypertasksS3": { getHypertasksStoragePublicUrl: (key) => `https://files.example.com/${key}` },
    "@/lib/storage/uploadTaskAttachmentToS3": {
      TASK_ATTACHMENT_PREFIX: "tasks/attachments",
      uploadTaskAttachmentToS3: async (_buffer, _name, _type, key) => { uploads.push(key); return `https://files.example.com/${key}`; },
      deleteTaskAttachmentObjectByKey: async (key) => { deletes.push(key); },
    },
    "@/lib/agents/visibility": { isVisibilityOnlyBody: () => false },
    "@/lib/agents/runtimeState": { clearAgentRuntimeSnapshot: async () => {} },
    "@/lib/mcp/agents/delegatedAccess": { checkAgentBoardDelegation: async () => null },
    "@/utils/controllers/agents/boardMembers": { getAccessibleAgentBoard: async () => null },
    "./updateBoards": { AgentBoardUpdateError: class extends Error {} },
  });
  const outcome = await handlePatchAgentRequest({
    json: async () => ({ display_name: "New", picture: { content_type: "image/png", data: PNG } }),
  }, "self").then(async (response) => ({ status: response.status, body: await response.json() }), (error) => ({ error }));
  return { outcome, uploads, deletes, reads };
}

test("an agent profile save answers from the returned row and removes the old picture", async () => {
  const { outcome, deletes, reads } = await saveProfile(async ({ where, data }) => {
    assert.deepEqual(where, { id: "agent-1", userId: 6 });
    return [{ id: "agent-1", ...data, revokedAt: null, archivedAt: null, runtimeType: "EXTERNAL", mcpTokenJti: "jti" }];
  });
  assert.deepEqual([outcome.status, outcome.body.agent.display_name, outcome.body.agent.has_token], [200, "New", true]);
  assert.ok(outcome.body.agent.photo_url.startsWith(PICTURES));
  assert.deepEqual([deletes, reads], [["tasks/attachments/agent-pictures/agent-1/old.png"], 1]);
});

test("a missed or failed agent profile save removes only the new picture", async () => {
  const missed = await saveProfile(async () => []);
  const failed = await saveProfile(async () => { throw new Error("database down"); });
  assert.equal(missed.outcome.status, 404);
  assert.equal(failed.outcome.error.message, "database down");
  for (const { uploads, deletes } of [missed, failed]) {
    assert.equal(uploads.length, 1);
    assert.deepEqual(deletes, uploads);
  }
});

async function sweep(t, project) {
  const secret = process.env.CRON_SECRET;
  process.env.CRON_SECRET = "test-cron-secret";
  t.after(() => {
    if (secret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = secret;
  });
  const started = [];
  const created = [];
  const { promise: released, resolve: release } = Promise.withResolvers();
  const read = (name, result) => async () => { started.push(name); await released; return result; };
  const prisma = {
    featureFlag: {
      updateMany: async () => ({ count: 1 }),
      findMany: async () => [{ key: "example-flag", releasedAt: new Date(0), mode: "EVERYONE", keep: false, removalTaskId: null }],
    },
    project: { findFirst: read("project", project) },
    label: { findFirst: read("label", { id: "label-1" }) },
    task: { findFirst: async () => null },
    $queryRaw: async () => [{ acquired: true }],
    $transaction: async (callback) => callback(prisma),
  };
  const { GET } = loadModule("src/app/api/cron/feature-flag-removals/route.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/flags": { ...stubFlags(), FEATURE_FLAG_KEYS: ["example-flag"], RETIRED_FEATURE_FLAG_KEYS: [], FEATURE_FLAG_TICKET_PROJECT_ID: 15 },
    "@/lib/flags/removal": {
      FLAG_REMOVAL_TICKETS_PER_RUN: 1, PENDING_REMOVAL_TASK_ID: -1,
      removalProfile: () => ({}), removalWindowForFlag: () => 14, selectDueFlags: (flags) => flags,
    },
    "@/utils/controllers/tasks/createTaskCore": {
      createProvisionedTaskCore: async (input) => { created.push(input); return { task: { id: 99 } }; },
    },
    "@/lib/mcp/tasks/agentMutationLeaseAdoption": { withAdoptedAgentMutationLease: async (_db, _agent, callback) => callback() },
  });
  const pending = GET(new NextRequest("https://app.hypertask.ai/api/cron/feature-flag-removals", {
    headers: { authorization: "Bearer test-cron-secret" },
  }));
  await new Promise(setImmediate);
  const overlapped = [...started];
  release();
  const response = await pending;
  return { overlapped, created, status: response.status, body: await response.json() };
}

test("the flag removal sweep reads its board and label together", async (t) => {
  const result = await sweep(t, { uniqueIdentifier: "HTPR", section: [{ id: 4389, section_title: "Backlog" }] });
  assert.deepEqual(result.overlapped, ["project", "label"]);
  assert.deepEqual([result.status, result.body.filed], [200, 1]);
  assert.deepEqual([result.created[0].labelIds, result.created[0].sectionId], [["label-1"], 4389]);
});

test("the flag removal sweep refuses a missing destination", async (t) => {
  for (const project of [null, { uniqueIdentifier: "HTPR", section: [] }]) {
    const result = await sweep(t, project);
    assert.deepEqual([result.status, result.body, result.created], [500, { error: "removal destination is not configured" }, []]);
  }
});
