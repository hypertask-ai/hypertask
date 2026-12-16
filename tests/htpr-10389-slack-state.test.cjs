const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

function fakeRedis() {
  const values = new Map();
  return {
    async set(key, value, ...args) {
      if (args.includes("NX") && values.has(key)) return null;
      values.set(key, value);
      return "OK";
    },
    async get(key) { return values.get(key) ?? null; },
    async eval(_script, _count, key, token) {
      if (values.get(key) !== token) return 0;
      values.delete(key);
      return 1;
    },
  };
}

function cronHarness({ failTaskId = null, overlap = false } = {}) {
  const posted = [], redis = fakeRedis();
  const rows = [{ id: "t1", lastMessageTs: "1.0", lastSummarizedTs: null, matchedTaskIds: [10, 11], channelId: "C1", threadTs: "1.0", summaryBatchId: null, install: { teamId: "team-1", installedByUserId: 6, encryptedBotToken: "cipher", team: { aiProviderSettings: {} } } }];
  let fail = failTaskId, arrived = 0, releaseFindMany;
  const gate = overlap ? new Promise((resolve) => { releaseFindMany = resolve; }) : Promise.resolve();
  const { GET } = loadModule("src/app/api/cron/slack-thread-summaries/route.ts", {
    "@/lib/cronAuthorization": { hasValidCronAuthorization: () => true },
    "@/lib/configs/general.config": { generalConfig: { hyperAiId: 77 } },
    "@/lib/crypto/byokCipher": { decryptSecret: () => "token" },
    "@/app/api/ai/_lib/planGate": { batchBackgroundAiEnabled: async () => false },
    "@/lib/redis": { getRedis: async () => redis },
    "@/lib/slack/threadSummary": { buildSlackThreadSummaryComment: async () => "Summary" },
    "@/lib/slack/threadSummaryBatch": {
      prepareSlackSummaryForBatch: async () => { throw new Error("batch off"); },
      submitSlackSummaryBatches: async () => ({ queued: [], failed: [] }),
    },
    "@/utils/controllers/comments/createCommentService": {
      createCommentService: async ({ taskId }) => {
        if (taskId === fail) { fail = null; throw new Error("post failed"); }
        posted.push(taskId);
      },
    },
    "@/lib/prisma": { __esModule: true, default: {
      slackWatchedThread: {
        fields: { lastMessageTs: "lastMessageTs" },
        findMany: async () => {
          if (overlap) { arrived += 1; if (arrived >= 2) releaseFindMany(); await gate; }
          return rows;
        },
        update: async ({ where, data }) => { const row = rows.find((item) => item.id === where.id); if (row) row.lastSummarizedTs = data.lastSummarizedTs; },
      },
      user: { findUnique: async () => ({ id: 77, email: "bot@example.com", displayName: "HyperAI", photoURL: null }) },
      task: { findMany: async ({ where }) => where.id.in.filter((id) => id === 10 || id === 11).map((id) => ({ id, projectId: 15, userId: 42 })) },
    } },
  });
  return { GET, posted };
}

function eventsHarness() {
  const row = { id: "thread-1", installId: "install-1", channelId: "C1", threadTs: "1.0", matchedTaskIds: [10], lastMessageTs: "50.0" };
  const rows = new Map([["install-1:C1:1.0", row]]);
  let arrived = 0, releaseGate, gateOpen = false;
  const gate = new Promise((resolve) => { releaseGate = resolve; });
  async function writeGate() {
    if (gateOpen) return;
    arrived += 1;
    if (arrived >= 2) { gateOpen = true; releaseGate(); }
    await gate;
  }
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const keyOf = (where) => { const key = where.installId_channelId_threadTs; return `${key.installId}:${key.channelId}:${key.threadTs}`; };
  const findStored = (where) => where.id ? [...rows.values()].find((item) => item.id === where.id) : rows.get(keyOf(where));
  const copy = (value) => value ? { ...value, matchedTaskIds: [...value.matchedTaskIds] } : null;
  const prisma = {
    slackInstall: { findUnique: async () => ({ id: "install-1", teamId: "team-1" }) },
    task: { findMany: async ({ where }) => where.OR.flatMap((clause) => clause.ticketNumber ? clause.ticketNumber.in : []).map((ticket) => ({ id: Number(ticket.split("-")[1]), project: { teamId: "team-1" } })) },
    slackWatchedThread: {
      findUnique: async ({ where }) => copy(findStored(where)),
      upsert: async (args) => {
        await writeGate();
        const stored = findStored(args.where);
        if (args.update.lastMessageTs === "100.0") await sleep(5);
        if (!stored) { const created = { id: "thread-1", ...args.create }; rows.set(keyOf(args.where), created); return copy(created); }
        const set = args.update.matchedTaskIds?.set;
        if (set) stored.matchedTaskIds = [...set];
        if (args.update.lastMessageTs !== undefined) stored.lastMessageTs = args.update.lastMessageTs;
        return copy(stored);
      },
      updateMany: async (args) => {
        await writeGate();
        if (args.data.lastMessageTs === "100.0") await sleep(5);
        const stored = findStored(args.where);
        if (!stored || stored.lastMessageTs !== args.where.lastMessageTs || JSON.stringify(stored.matchedTaskIds) !== JSON.stringify(args.where.matchedTaskIds.equals)) return { count: 0 };
        const set = args.data.matchedTaskIds?.set;
        if (set) stored.matchedTaskIds = [...set];
        if (args.data.lastMessageTs !== undefined) stored.lastMessageTs = args.data.lastMessageTs;
        return { count: 1 };
      },
    },
  };
  const { POST } = loadModule("src/app/api/slack/events/route.ts", {
    "@vercel/functions": { waitUntil: () => {} },
    "@/lib/slack/signature": { verifySlackSignature: () => true },
    "@/lib/slack/uninstall": {},
    "@/lib/slack/rateLimit": { claimSlackActionCapacity: async () => true },
    "@/lib/slack/assistant": { saveSlackAssistantContext: async () => {} },
    "@/lib/slack/taskCreateIntent": { claimSlackEventOnce: async () => true, hasSlackCreateTaskIntent: () => false },
    "@/lib/prisma": { __esModule: true, default: prisma },
  });
  return { POST, row: () => rows.get("install-1:C1:1.0") };
}

test("overlapping cron ticks post one summary per task", async () => {
  const harness = cronHarness({ overlap: true });
  const GET = () => harness.GET(new Request("https://app.hypertask.ai/api/cron/slack-thread-summaries"));
  const [first, second] = await Promise.all([GET(), GET()]);
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.deepEqual(harness.posted.sort((left, right) => left - right), [10, 11]);
});

test("a partial multi-task failure retries only undelivered tasks", async () => {
  const harness = cronHarness({ failTaskId: 11 });
  const GET = () => harness.GET(new Request("https://app.hypertask.ai/api/cron/slack-thread-summaries"));
  assert.equal((await GET()).status, 200);
  assert.deepEqual(harness.posted, [10]);
  assert.equal((await GET()).status, 200);
  assert.deepEqual(harness.posted, [10, 11]);
});

test("concurrent thread events merge ticket links and keep the latest timestamp", async () => {
  const harness = eventsHarness();
  const post = (ts, text) => harness.POST(new Request("https://app.hypertask.ai/api/slack/events", { method: "POST", body: JSON.stringify({ type: "event_callback", team_id: "T1", event: { type: "message", channel_type: "channel", channel: "C1", thread_ts: "1.0", ts, user: "U1", text } }) }));
  const [first, second] = await Promise.all([post("100.0", "see HTPR-20"), post("200.0", "see HTPR-30")]);
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  const current = harness.row();
  assert.deepEqual([...current.matchedTaskIds].sort((left, right) => left - right), [10, 20, 30]);
  assert.equal(current.lastMessageTs, "200.0");
});

test("workspace revocation deletes an install touched during the delete", async () => {
  const { deleteSlackInstallForRevocation } = loadModule("src/lib/slack/uninstall.ts", { "@/lib/crypto/byokCipher": { decryptSecret: (value) => value } });
  const install = { id: "install-1", botUserId: "B1", encryptedBotToken: "xoxb-test", updatedAt: new Date("2026-09-09T12:00:00Z") };
  const deleted = [];
  const db = { slackInstall: {
    findUnique: async () => ({ ...install }),
    deleteMany: async ({ where }) => {
      deleted.push(where);
      install.updatedAt = new Date("2026-09-11T09:00:00Z");
      if (where.id !== install.id) return { count: 0 };
      const cutoff = where.updatedAt?.lte;
      return cutoff && install.updatedAt > cutoff ? { count: 0 } : { count: 1 };
    },
  } };
  const result = await deleteSlackInstallForRevocation(db, { team_id: "T1", event: { type: "app_uninstalled", event_ts: "1789100000.000100" } });
  assert.equal(result, "deleted");
  assert.deepEqual(deleted, [{ id: "install-1" }]);
});
