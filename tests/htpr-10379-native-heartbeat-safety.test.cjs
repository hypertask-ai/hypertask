const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const { hasValidCronAuthorization: auth } = loadModule("src/lib/cronAuthorization.ts");
const allowance = loadModule("src/lib/aiAllowancePolicy.ts");
const envelope = loadModule("src/lib/nativeAgent/heartbeatTurnEnvelope.ts");
const orig = { CRON_SECRET: process.env.CRON_SECRET, NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL };
test.beforeEach(() => { process.env.CRON_SECRET = "fixture-secret"; process.env.NEXT_PUBLIC_APP_URL = "https://fixture.test"; });
test.afterEach(() => { for (const [k, v] of Object.entries(orig)) v === undefined ? delete process.env[k] : (process.env[k] = v); });
const agentOf = (id, userId, heartbeatAt = null) => ({ id, userId, displayName: id, heartbeatAt });
function memRedis(hooks = {}) {
  const store = new Map();
  return {
    store,
    get: async (key) => { await hooks.beforeGet?.(key, store); return store.get(key) ?? null; },
    mget: async (keys) => keys.map((key) => store.get(key) ?? null),
    set: async (key, value, _ex, _ttl, nx) => { if (nx === "NX" && store.has(key)) return null; store.set(key, value); return "OK"; },
    eval: async (_s, _k, key, expected, next) => { await hooks.beforeEval?.(key, expected, next, store); if (store.get(key) !== expected) return 0; store.set(key, next); await hooks.afterEval?.(key, next); return 1; },
  };
}
function harness(t, { agents, fetchImpl, redisHooks = {} }) {
  const events = [], notices = new Map(agents.map((a) => [a.id, []]));
  const deliveredNotices = [], errors = [], messages = new Map();
  const redis = memRedis({ ...redisHooks, afterEval: async (k, next) => { events.push({ type: "redis.cas", status: JSON.parse(next).status }); await redisHooks.afterEval?.(k, next); } });
  const execution = loadModule("src/app/api/ai/_lib/heartbeatExecution.ts", { "@/lib/redis": { getRedis: async () => redis } });
  let now = Date.parse("2026-10-01T12:00:00.000Z");
  const inWindow = (id, after, through) => (notices.get(id) ?? []).filter((x) => envelope.isNotificationInHeartbeatWindow(x.createdAt, after?.toISOString() ?? null, through.toISOString()));
  const db = {
    agent: {
      findMany: async ({ take }) => [...agents].sort((a, b) => (a.heartbeatAt?.getTime() ?? -Infinity) - (b.heartbeatAt?.getTime() ?? -Infinity)).slice(0, take).map((a) => ({ ...a })),
      findFirst: async ({ where, select }) => { const w = select.notificationsToAgent.where; return { notificationsToAgent: inWindow(where.id, w.after, w.through).slice(0, 1) }; },
      updateMany: async ({ where, data }) => {
        const target = agents.find((a) => a.id === where.id);
        if (!target || (where.heartbeatAt?.getTime() ?? null) !== (target.heartbeatAt?.getTime() ?? null)) return { count: 0 };
        events.push({ type: "agent.updateMany", agentId: target.id, from: target.heartbeatAt?.toISOString() ?? null, to: data.heartbeatAt?.toISOString() ?? null });
        target.heartbeatAt = data.heartbeatAt; return { count: 1 };
      },
    },
    chatSession: { upsert: async ({ where }) => ({ id: `session-${where.userId_agentId.agentId}` }) },
    chatMessage: {
      findMany: async ({ where }) => where.id.in.flatMap((id) => (messages.has(id) ? [messages.get(id)] : [])),
      findUnique: async ({ where }) => messages.get(where.id) ?? null,
      create: async ({ data }) => { messages.set(data.id, { ...data, createdAt: new Date(now) }); return data; },
      deleteMany: async ({ where }) => {
        const existing = messages.get(where.id);
        if (!existing || existing.sessionId !== where.sessionId) return { count: 0 };
        messages.delete(where.id); events.push({ type: "chatMessage.deleteMany", id: where.id }); return { count: 1 };
      },
    },
    $queryRaw: async () => [{ databaseNow: new Date(now + 1_000) }],
    $transaction: async (cb) => cb(db),
  };
  const route = loadModule("src/app/api/cron/native-agent-heartbeat/route.ts", {
    "next/server": { NextResponse: Response, after: () => {} },
    "@prisma/client": { Prisma: { sql: () => ({}), TransactionIsolationLevel: { Serializable: "Serializable" } } },
    "@/lib/prisma": { __esModule: true, default: db }, "@/lib/cronAuthorization": { hasValidCronAuthorization: auth },
    "@/lib/ai/chatAlerts/service": { sweepAiChatAlerts: async () => {} }, "@/lib/flags": { withFeatureFlagSnapshot: (cb) => cb() },
    "@/utils/controllers/notifications/getStructuredInboxForAgent": { agentInboxVisibilityWhere: (_u, w) => w, getStructuredInboxForAgent: async ({ agentId, window }) => ({ ok: true, notifications: inWindow(agentId, window.after, window.through) }) },
    "@/lib/realtime/server": { broadcastInboxChange: async () => {} }, "@/app/api/ai/_lib/heartbeatExecution": execution,
    "@/lib/aiAllowancePolicy": allowance, "@/lib/nativeAgent/heartbeatTurnEnvelope": envelope,
    "./agentMessageDelivery": { deliverAgentMessageNotification: async (args) => { deliveredNotices.push(args); return "created"; } },
  });
  t.mock.method(console, "error", (...args) => errors.push(args));
  t.mock.method(global, "fetch", (url, options) => fetchImpl({ url, options, execution, messages, agents, redis }));
  return {
    agents, redis, execution, messages, deliveredNotices, events,
    advance: (ms = 15 * 60_000) => { now += ms; },
    addNotification: (agentId, createdAt = new Date(now)) => { const list = notices.get(agentId) ?? []; list.push({ id: `${agentId}-${list.length + 1}`, createdAt }); notices.set(agentId, list); },
    run: async () => {
      const response = await route.GET(new Request("https://fixture.test/api/cron/native-agent-heartbeat", { headers: { authorization: "Bearer fixture-secret" } }));
      const body = await response.json();
      assert.equal(errors.length, 0, JSON.stringify(errors)); return { status: response.status, body };
    },
  };
}
test("failHeartbeatExecution enforces expected status and unmutated CAS fencing", async () => {
  const redis = memRedis(), execution = loadModule("src/app/api/ai/_lib/heartbeatExecution.ts", { "@/lib/redis": { getRedis: async () => redis } });
  const claimedAt = new Date("2026-10-01T10:00:00.000Z"), ids = execution.heartbeatExecutionIds("agent-cas", claimedAt);
  const identity = { ...ids, agentId: "agent-cas", userId: 42, sessionId: "session-cas", claimedAt: claimedAt.toISOString() };
  await execution.reserveHeartbeatExecution({ ...identity, previousHeartbeatAt: null }); await execution.startHeartbeatExecution(identity);
  assert.equal(await execution.failHeartbeatExecution(ids.executionId, "expected reserved only", { allowedStatuses: ["reserved"], requireUnmutated: true }), false);
  assert.equal((await execution.getHeartbeatExecution(ids.executionId)).status, "running"); await execution.markHeartbeatMutationStarted(ids.executionId);
  assert.equal(await execution.failHeartbeatExecution(ids.executionId, "stale running", { allowedStatuses: ["running"], requireUnmutated: true }), false);
  const blocked = await execution.getHeartbeatExecution(ids.executionId);
  assert.equal(blocked.status, "running"); assert.equal(blocked.mutationStarted, true); await execution.completeHeartbeatExecution(ids.executionId);
  assert.equal(await execution.failHeartbeatExecution(ids.executionId, "late fail", { allowedStatuses: ["running"], requireUnmutated: true }), false);
  assert.equal((await execution.getHeartbeatExecution(ids.executionId)).status, "completed");
  const nextClaim = new Date("2026-10-01T10:15:00.000Z"), reservedIds = execution.heartbeatExecutionIds("agent-cas", nextClaim);
  await execution.reserveHeartbeatExecution({ ...reservedIds, agentId: "agent-cas", userId: 42, sessionId: "session-cas", claimedAt: nextClaim.toISOString(), previousHeartbeatAt: claimedAt.toISOString() });
  assert.equal(await execution.failHeartbeatExecution(reservedIds.executionId, "pre-start error", { allowedStatuses: ["reserved"], requireUnmutated: true }), true);
  assert.equal((await execution.getHeartbeatExecution(reservedIds.executionId)).status, "failed");
});
function seedStale(h, agent, claimedAt) {
  const ids = h.execution.heartbeatExecutionIds(agent.id, claimedAt), stale = new Date(Date.now() - 20 * 60_000).toISOString();
  h.redis.store.set(`native-agent-heartbeat:execution:v1:${ids.executionId}`, JSON.stringify({ version: 1, ...ids, agentId: agent.id, userId: agent.userId, sessionId: `session-${agent.id}`, claimedAt: claimedAt.toISOString(), previousHeartbeatAt: "2026-10-01T09:45:00.000Z", status: "running", mutationStarted: false, notificationDelivered: false, createdAt: stale, updatedAt: stale }));
  h.messages.set(ids.userMessageId, { id: ids.userMessageId, sessionId: `session-${agent.id}`, role: "human", content: "prompt" });
  return ids;
}
for (const [name, patch, expected] of [["mutationStarted flips true", { mutationStarted: true }, "running"], ["completed concurrently", { status: "completed" }, "completed"]]) {
  test(`recoverPriorExecution does not rewind heartbeatAt if ${name}`, async (t) => {
    const claimedAt = new Date("2026-10-01T10:00:00.000Z"), agent = agentOf(`agent-race-${expected}`, 7, claimedAt);
    let raced = false;
    const h = harness(t, {
      agents: [agent],
      redisHooks: { beforeEval: async (key, _e, next, store) => {
        if (raced || JSON.parse(next).status !== "failed") return;
        raced = true; const cur = JSON.parse(store.get(key)); store.set(key, JSON.stringify({ ...cur, ...patch, updatedAt: new Date().toISOString() }));
      } },
      fetchImpl: async () => assert.fail("recovery must not start a replay stream"),
    });
    const ids = seedStale(h, agent, claimedAt), result = await h.run();
    assert.equal(raced, true); assert.equal(result.status, 200); assert.equal(agent.heartbeatAt.toISOString(), claimedAt.toISOString());
    assert.equal(h.messages.has(ids.userMessageId), true); assert.equal((await h.execution.getHeartbeatExecution(ids.executionId)).status, expected);
  });
}
test("pre-start error invalidates reserved execution before restoreClaim and blocks delayed start", async (t) => {
  const agent = agentOf("agent-prestart-fail", 10);
  let capturedTurn = null, capturedIds = null;
  const h = harness(t, {
    agents: [agent],
    fetchImpl: async ({ options }) => {
      const payload = JSON.parse(options.body); capturedTurn = envelope.decodeHeartbeatTurnMessage(payload.message);
      capturedIds = { executionId: payload.heartbeat_execution_id, userMessageId: payload.user_message_id, assistantMessageId: payload.assistant_message_id, sessionId: payload.session_id };
      return new Response("event: error\ndata: {\"content\":\"temporarily unavailable\"}\n\n", { status: 503 });
    },
  });
  h.addNotification(agent.id);
  const result = await h.run();
  assert.equal(result.status, 500); assert.equal(agent.heartbeatAt, null); assert.equal(h.messages.has(capturedIds.userMessageId), false);
  const failIndex = h.events.findIndex((e) => e.type === "redis.cas" && e.status === "failed"); const rewindIndex = h.events.findIndex((e) => e.type === "agent.updateMany" && e.to === null);
  assert.ok(failIndex >= 0 && rewindIndex > failIndex);
  assert.equal((await h.execution.getHeartbeatExecution(capturedIds.executionId)).status, "failed");
  assert.equal(await h.execution.verifyHeartbeatExecutionReservation({ executionId: capturedIds.executionId, agentId: agent.id, claimedAt: capturedTurn.metadata.claimedAt }), null);
  await assert.rejects(h.execution.startHeartbeatExecution({ ...capturedIds, agentId: agent.id, userId: agent.userId, claimedAt: capturedTurn.metadata.claimedAt }), /Heartbeat execution is failed/);
});
test("pre-start error aborts restoreClaim if delayed stream started concurrently", async (t) => {
  const agent = agentOf("agent-prestart-race", 11);
  let capturedIds = null, raced = false;
  const h = harness(t, {
    agents: [agent],
    redisHooks: { beforeEval: async (key, _e, next, store) => {
      if (raced || JSON.parse(next).status !== "failed") return;
      raced = true; const cur = JSON.parse(store.get(key)); store.set(key, JSON.stringify({ ...cur, status: "running", mutationStarted: true, updatedAt: new Date().toISOString() }));
    } },
    fetchImpl: async ({ options }) => {
      const payload = JSON.parse(options.body); capturedIds = { executionId: payload.heartbeat_execution_id, userMessageId: payload.user_message_id };
      return new Response("event: error\ndata: {\"content\":\"proxy 502\"}\n\n", { status: 502 });
    },
  });
  h.addNotification(agent.id);
  await h.run();
  assert.equal(raced, true); assert.notEqual(agent.heartbeatAt, null); assert.equal(h.messages.has(capturedIds.userMessageId), true);
  assert.equal((await h.execution.getHeartbeatExecution(capturedIds.executionId)).status, "running");
});
const allowanceError = (content, period, teamId) => new Response(`event: error\ndata: ${JSON.stringify({ content, allowancePeriod: period, allowanceTeamId: teamId })}\n\n`);
const turnOf = (payload) => envelope.decodeHeartbeatTurnMessage(payload.message);
const startPayload = (execution, agentId, userId, payload, turn) => execution.startHeartbeatExecution({ executionId: payload.heartbeat_execution_id, agentId, userId, sessionId: payload.session_id, userMessageId: payload.user_message_id, assistantMessageId: payload.assistant_message_id, claimedAt: turn.metadata.claimedAt });
test("20 allowance-exhausted native agents advance heartbeatAt and never starve a healthy agent", async (t) => {
  const capped = Array.from({ length: 20 }, (_, i) => agentOf(`capped-${i + 1}`, 100 + i)), healthy = agentOf("healthy-21", 200, new Date("2026-10-01T11:00:00.000Z")), wokenHealthy = [];
  const h = harness(t, {
    agents: [...capped, healthy],
    fetchImpl: async ({ options, execution, messages }) => {
      const payload = JSON.parse(options.body), turn = turnOf(payload), agentId = turn.metadata.agentId, userId = agentId === healthy.id ? healthy.userId : Number(agentId.split("-")[1]) + 99;
      await startPayload(execution, agentId, userId, payload, turn);
      if (agentId === healthy.id) {
        wokenHealthy.push(agentId); messages.set(payload.assistant_message_id, { id: payload.assistant_message_id, sessionId: payload.session_id, role: "assistant", content: "<p>Handled inbox</p>" });
        await execution.completeHeartbeatExecution(payload.heartbeat_execution_id); return new Response("event: done\ndata: {\"status\":\"complete\"}\n\n");
      }
      await execution.failHeartbeatExecution(payload.heartbeat_execution_id, allowance.SHARED_AI_ALLOWANCE_EXCEEDED_MESSAGE); return allowanceError(allowance.SHARED_AI_ALLOWANCE_EXCEEDED_MESSAGE, "2026-10", "team-capped");
    },
  });
  for (const a of capped) h.addNotification(a.id); h.addNotification(healthy.id);
  const first = await h.run(); assert.equal(first.status, 200); assert.equal(first.body.agents, 20); assert.equal(first.body.woken, 0); assert.equal(h.deliveredNotices.length, 20);
  for (const a of capped) {
    assert.equal(a.heartbeatAt?.toISOString(), "2026-10-01T12:00:00.000Z", `capped agent ${a.id} must advance heartbeatAt instead of rewinding to null`);
    const ids = h.execution.heartbeatExecutionIds(a.id, a.heartbeatAt); assert.equal((await h.execution.getHeartbeatExecution(ids.executionId)).status, "paused_allowance");
  }
  assert.equal(wokenHealthy.length, 0); h.advance(); const second = await h.run();
  assert.equal(second.status, 200); assert.equal(second.body.woken, 1); assert.deepEqual(wokenHealthy, [healthy.id]);
  assert.equal(healthy.heartbeatAt.toISOString(), "2026-10-01T12:15:00.000Z"); h.advance();
  const third = await h.run();
  assert.equal(third.status, 200); assert.deepEqual(third.body.failed, []); assert.equal(h.deliveredNotices.length, 21);
  h.advance(); const fourth = await h.run();
  assert.equal(fourth.status, 200); assert.deepEqual(fourth.body.failed, []); assert.equal(h.deliveredNotices.length, 21);
  for (const a of capped) assert.ok(a.heartbeatAt >= new Date("2026-10-01T12:30:00.000Z"), `capped agent ${a.id} must be served within two runs`);
});
test("daily allowance-exhausted native agent rotates without rewinding heartbeatAt or posting monthly notice", async (t) => {
  const agent = agentOf("daily-capped-1", 301);
  const h = harness(t, {
    agents: [agent],
    fetchImpl: async ({ options, execution }) => {
      const payload = JSON.parse(options.body), turn = turnOf(payload);
      await startPayload(execution, agent.id, agent.userId, payload, turn);
      await execution.failHeartbeatExecution(payload.heartbeat_execution_id, allowance.DAILY_AI_ALLOWANCE_EXCEEDED_MESSAGE); return allowanceError(allowance.DAILY_AI_ALLOWANCE_EXCEEDED_MESSAGE, "2026-10", "team-free");
    },
  });
  h.addNotification(agent.id);
  const tick = await h.run();
  assert.equal(tick.status, 200); assert.equal(agent.heartbeatAt?.toISOString(), "2026-10-01T12:00:00.000Z"); assert.equal(h.deliveredNotices.length, 0);
  const ids = h.execution.heartbeatExecutionIds(agent.id, agent.heartbeatAt);
  assert.equal((await h.execution.getHeartbeatExecution(ids.executionId)).status, "paused_allowance");
  assert.equal(h.messages.has(ids.userMessageId), false);
});
const streamFailure = () => new Response("event: error\ndata: {\"content\":\"temporarily unavailable\"}\n\n", { status: 503 });
const answerTurn = (messages, payload) => {
  messages.set(payload.assistant_message_id, { id: payload.assistant_message_id, sessionId: payload.session_id, role: "assistant", content: "<p>Handled inbox</p>" });
  return new Response("event: done\ndata: {\"status\":\"complete\"}\n\n");
};
test("20 agents that keep failing rotate behind a healthy agent and keep their inbox cursor", async (t) => {
  const cursor = new Date("2026-10-01T10:00:00.000Z");
  const stuck = Array.from({ length: 20 }, (_, i) => agentOf(`stuck-${i + 1}`, 400 + i, cursor));
  const healthy = agentOf("healthy", 500, new Date("2026-10-01T11:00:00.000Z"));
  const h = harness(t, {
    agents: [...stuck, healthy],
    fetchImpl: async ({ options, messages }) => {
      const payload = JSON.parse(options.body);
      return turnOf(payload).metadata.agentId === healthy.id ? answerTurn(messages, payload) : streamFailure();
    },
  });
  for (const agent of h.agents) h.addNotification(agent.id);
  const first = await h.run();
  assert.equal(first.body.woken, 0); assert.equal(first.body.failed.length, 20);
  for (const agent of stuck) assert.equal(agent.heartbeatAt.toISOString(), cursor.toISOString());
  h.advance();
  const second = await h.run();
  assert.equal(second.body.woken, 1);
  assert.equal(healthy.heartbeatAt.toISOString(), "2026-10-01T12:15:00.000Z");
});
test("agents skipped by the run deadline go before the slow agent on the next run", async (t) => {
  const cursor = new Date("2026-10-01T10:00:00.000Z");
  const slow = agentOf("slow", 600, cursor), waiting = agentOf("waiting", 601, new Date("2026-10-01T11:00:00.000Z"));
  const realNow = Date.now, attempted = [];
  let elapsed = 0;
  t.mock.method(Date, "now", () => realNow() + elapsed);
  const h = harness(t, {
    agents: [slow, waiting],
    fetchImpl: async ({ options, messages }) => {
      const payload = JSON.parse(options.body), { agentId } = turnOf(payload).metadata;
      attempted.push(agentId);
      if (agentId === waiting.id) return answerTurn(messages, payload);
      elapsed += 250_000;
      return streamFailure();
    },
  });
  h.addNotification(slow.id); h.addNotification(waiting.id);
  const first = await h.run();
  assert.deepEqual(attempted, [slow.id]);
  assert.ok(first.body.failed.includes("waiting: skipped, run deadline reached"));
  h.advance();
  const second = await h.run();
  assert.deepEqual(attempted, [slow.id, waiting.id, slow.id]);
  assert.equal(second.body.woken, 1);
  assert.equal(slow.heartbeatAt.toISOString(), cursor.toISOString());
});
