const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const { hasValidCronAuthorization } = loadModule("src/lib/cronAuthorization.ts");
const allowancePolicy = loadModule("src/lib/aiAllowancePolicy.ts");
const envelope = loadModule("src/lib/nativeAgent/heartbeatTurnEnvelope.ts");

const originalEnv = {
  CRON_SECRET: process.env.CRON_SECRET,
  NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
};

test.beforeEach(() => {
  process.env.CRON_SECRET = "fixture-secret";
  process.env.NEXT_PUBLIC_APP_URL = "https://fixture.test";
});

test.afterEach(() => {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function createMemoryRedis(hooks = {}) {
  const store = new Map();
  return {
    store,
    async get(key) {
      await hooks.beforeGet?.(key, store);
      return store.get(key) ?? null;
    },
    async set(key, value, _ex, _ttl, nx) {
      if (nx === "NX" && store.has(key)) return null;
      store.set(key, value);
      return "OK";
    },
    async eval(_script, _keyCount, key, expectedRaw, nextRaw) {
      await hooks.beforeEval?.(key, expectedRaw, nextRaw, store);
      if (store.get(key) !== expectedRaw) return 0;
      store.set(key, nextRaw);
      await hooks.afterEval?.(key, nextRaw);
      return 1;
    },
  };
}

function createHarness(t, { agents, fetchImpl, redisHooks = {} }) {
  const events = [];
  const redis = createMemoryRedis({
    ...redisHooks,
    afterEval: async (key, nextRaw) => {
      events.push({ type: "redis.cas", status: JSON.parse(nextRaw).status });
      await redisHooks.afterEval?.(key, nextRaw);
    },
  });
  const execution = loadModule("src/app/api/ai/_lib/heartbeatExecution.ts", {
    "@/lib/redis": { getRedis: async () => redis },
  });
  const notificationsByAgent = new Map(agents.map((agent) => [agent.id, []]));
  const messages = new Map();
  const deliveredNotices = [];
  const errors = [];
  let now = Date.parse("2026-10-01T12:00:00.000Z");

  const inWindow = (agentId, after, through) =>
    (notificationsByAgent.get(agentId) ?? []).filter((item) =>
      envelope.isNotificationInHeartbeatWindow(
        item.createdAt,
        after?.toISOString() ?? null,
        through.toISOString(),
      ),
    );

  const db = {
    agent: {
      findMany: async ({ take }) =>
        [...agents]
          .sort((left, right) => {
            if (left.heartbeatAt === null && right.heartbeatAt === null) return 0;
            if (left.heartbeatAt === null) return -1;
            if (right.heartbeatAt === null) return 1;
            return left.heartbeatAt.getTime() - right.heartbeatAt.getTime();
          })
          .slice(0, take)
          .map((item) => ({ ...item })),
      findFirst: async ({ where, select }) => {
        const window = select.notificationsToAgent.where;
        return {
          notificationsToAgent: inWindow(where.id, window.after, window.through).slice(0, 1),
        };
      },
      updateMany: async ({ where, data }) => {
        const target = agents.find((item) => item.id === where.id);
        if (!target) return { count: 0 };
        const expected = where.heartbeatAt ? where.heartbeatAt.getTime() : null;
        const current = target.heartbeatAt ? target.heartbeatAt.getTime() : null;
        if (expected !== current) return { count: 0 };
        events.push({
          type: "agent.updateMany",
          agentId: target.id,
          from: target.heartbeatAt?.toISOString() ?? null,
          to: data.heartbeatAt?.toISOString() ?? null,
        });
        target.heartbeatAt = data.heartbeatAt;
        return { count: 1 };
      },
    },
    chatSession: {
      upsert: async ({ where }) => ({ id: `session-${where.userId_agentId.agentId}` }),
    },
    chatMessage: {
      findMany: async ({ where }) =>
        where.id.in.flatMap((id) => (messages.has(id) ? [messages.get(id)] : [])),
      findUnique: async ({ where }) => messages.get(where.id) ?? null,
      create: async ({ data }) => {
        messages.set(data.id, { ...data, createdAt: new Date(now) });
        return data;
      },
      deleteMany: async ({ where }) => {
        const existing = messages.get(where.id);
        if (!existing || existing.sessionId !== where.sessionId) return { count: 0 };
        messages.delete(where.id);
        events.push({ type: "chatMessage.deleteMany", id: where.id });
        return { count: 1 };
      },
    },
    $queryRaw: async () => [{ databaseNow: new Date(now + 1_000) }],
    $transaction: async (callback) => callback(db),
  };

  const route = loadModule("src/app/api/cron/native-agent-heartbeat/route.ts", {
    "next/server": { NextResponse: Response, after: () => {} },
    "@prisma/client": {
      Prisma: {
        sql: () => ({}),
        TransactionIsolationLevel: { Serializable: "Serializable" },
      },
    },
    "@/lib/prisma": { __esModule: true, default: db },
    "@/lib/cronAuthorization": { hasValidCronAuthorization },
    "@/lib/ai/chatAlerts/service": { sweepAiChatAlerts: async () => {} },
    "@/utils/controllers/notifications/getStructuredInboxForAgent": {
      agentInboxVisibilityWhere: (_userId, window) => window,
      getStructuredInboxForAgent: async ({ agentId, window }) => ({
        ok: true,
        notifications: inWindow(agentId, window.after, window.through),
      }),
    },
    "@/lib/flags": { withFeatureFlagSnapshot: (callback) => callback() },
    "@/lib/realtime/server": { broadcastInboxChange: async () => {} },
    "@/app/api/ai/_lib/heartbeatExecution": execution,
    "@/lib/aiAllowancePolicy": allowancePolicy,
    "./agentMessageDelivery": {
      deliverAgentMessageNotification: async (args) => {
        deliveredNotices.push(args);
        return "created";
      },
    },
    "@/lib/nativeAgent/heartbeatTurnEnvelope": envelope,
  });

  t.mock.method(console, "error", (...args) => errors.push(args));
  t.mock.method(global, "fetch", (url, options) =>
    fetchImpl({ url, options, execution, messages, agents, redis }),
  );

  return {
    agents,
    redis,
    execution,
    messages,
    deliveredNotices,
    events,
    setNow: (ms) => {
      now = ms;
    },
    advance: (ms = 15 * 60_000) => {
      now += ms;
    },
    addNotification: (agentId, createdAt = new Date(now)) => {
      const list = notificationsByAgent.get(agentId) ?? [];
      list.push({ id: `${agentId}-${list.length + 1}`, createdAt });
      notificationsByAgent.set(agentId, list);
    },
    run: async () => {
      const response = await route.GET(
        new Request("https://fixture.test/api/cron/native-agent-heartbeat", {
          headers: { authorization: "Bearer fixture-secret" },
        }),
      );
      const body = await response.json();
      assert.equal(errors.length, 0, JSON.stringify(errors));
      return { status: response.status, body };
    },
  };
}

test("failHeartbeatExecution enforces expected status and unmutated CAS fencing", async () => {
  const redis = createMemoryRedis();
  const execution = loadModule("src/app/api/ai/_lib/heartbeatExecution.ts", {
    "@/lib/redis": { getRedis: async () => redis },
  });
  const claimedAt = new Date("2026-10-01T10:00:00.000Z");
  const ids = execution.heartbeatExecutionIds("agent-cas", claimedAt);
  const identity = {
    ...ids,
    agentId: "agent-cas",
    userId: 42,
    sessionId: "session-cas",
    claimedAt: claimedAt.toISOString(),
  };

  await execution.reserveHeartbeatExecution({
    ...identity,
    previousHeartbeatAt: null,
  });
  await execution.startHeartbeatExecution(identity);
  assert.equal(
    await execution.failHeartbeatExecution(ids.executionId, "expected reserved only", {
      allowedStatuses: ["reserved"],
      requireUnmutated: true,
    }),
    false,
  );
  assert.equal((await execution.getHeartbeatExecution(ids.executionId)).status, "running");

  await execution.markHeartbeatMutationStarted(ids.executionId);
  assert.equal(
    await execution.failHeartbeatExecution(ids.executionId, "stale running", {
      allowedStatuses: ["running"],
      requireUnmutated: true,
    }),
    false,
  );
  const afterBlockedFail = await execution.getHeartbeatExecution(ids.executionId);
  assert.equal(afterBlockedFail.status, "running");
  assert.equal(afterBlockedFail.mutationStarted, true);

  await execution.completeHeartbeatExecution(ids.executionId);
  assert.equal(
    await execution.failHeartbeatExecution(ids.executionId, "late fail", {
      allowedStatuses: ["running"],
      requireUnmutated: true,
    }),
    false,
  );
  assert.equal((await execution.getHeartbeatExecution(ids.executionId)).status, "completed");

  const reservedClaim = new Date("2026-10-01T10:15:00.000Z");
  const reservedIds = execution.heartbeatExecutionIds("agent-cas", reservedClaim);
  await execution.reserveHeartbeatExecution({
    ...reservedIds,
    agentId: "agent-cas",
    userId: 42,
    sessionId: "session-cas",
    claimedAt: reservedClaim.toISOString(),
    previousHeartbeatAt: claimedAt.toISOString(),
  });
  assert.equal(
    await execution.failHeartbeatExecution(reservedIds.executionId, "pre-start error", {
      allowedStatuses: ["reserved"],
      requireUnmutated: true,
    }),
    true,
  );
  assert.equal((await execution.getHeartbeatExecution(reservedIds.executionId)).status, "failed");
});

test("recoverPriorExecution does not rewind heartbeatAt if mutationStarted flips true concurrently", async (t) => {
  const claimedAt = new Date("2026-10-01T10:00:00.000Z");
  const previousHeartbeatAt = "2026-10-01T09:45:00.000Z";
  const agent = {
    id: "agent-race-mutate",
    userId: 7,
    displayName: "Race agent",
    heartbeatAt: claimedAt,
  };
  let raced = false;
  const harness = createHarness(t, {
    agents: [agent],
    redisHooks: {
      beforeEval: async (key, _expected, nextRaw, store) => {
        if (raced) return;
        const parsed = JSON.parse(nextRaw);
        if (parsed.status !== "failed") return;
        raced = true;
        const current = JSON.parse(store.get(key));
        store.set(
          key,
          JSON.stringify({
            ...current,
            mutationStarted: true,
            updatedAt: new Date().toISOString(),
          }),
        );
      },
    },
    fetchImpl: async () => assert.fail("recovery must not start a replay stream"),
  });

  const ids = harness.execution.heartbeatExecutionIds(agent.id, claimedAt);
  const staleUpdatedAt = new Date(Date.now() - 20 * 60_000).toISOString();
  harness.redis.store.set(
    `native-agent-heartbeat:execution:v1:${ids.executionId}`,
    JSON.stringify({
      version: 1,
      ...ids,
      agentId: agent.id,
      userId: agent.userId,
      sessionId: `session-${agent.id}`,
      claimedAt: claimedAt.toISOString(),
      previousHeartbeatAt,
      status: "running",
      mutationStarted: false,
      notificationDelivered: false,
      createdAt: staleUpdatedAt,
      updatedAt: staleUpdatedAt,
    }),
  );
  harness.messages.set(ids.userMessageId, {
    id: ids.userMessageId,
    sessionId: `session-${agent.id}`,
    role: "human",
    content: "prompt",
  });

  const result = await harness.run();
  assert.equal(raced, true);
  assert.equal(result.status, 200);
  assert.equal(agent.heartbeatAt.toISOString(), claimedAt.toISOString());
  assert.equal(harness.messages.has(ids.userMessageId), true);
  assert.equal(
    (await harness.execution.getHeartbeatExecution(ids.executionId)).status,
    "running",
  );
});

test("recoverPriorExecution does not rewind heartbeatAt if execution completes concurrently", async (t) => {
  const claimedAt = new Date("2026-10-01T10:00:00.000Z");
  const previousHeartbeatAt = "2026-10-01T09:45:00.000Z";
  const agent = {
    id: "agent-race-complete",
    userId: 8,
    displayName: "Race complete agent",
    heartbeatAt: claimedAt,
  };
  let raced = false;
  const harness = createHarness(t, {
    agents: [agent],
    redisHooks: {
      beforeEval: async (key, _expected, nextRaw, store) => {
        if (raced) return;
        const parsed = JSON.parse(nextRaw);
        if (parsed.status !== "failed") return;
        raced = true;
        const current = JSON.parse(store.get(key));
        store.set(
          key,
          JSON.stringify({
            ...current,
            status: "completed",
            updatedAt: new Date().toISOString(),
          }),
        );
      },
    },
    fetchImpl: async () => assert.fail("recovery must not start a replay stream"),
  });

  const ids = harness.execution.heartbeatExecutionIds(agent.id, claimedAt);
  const staleUpdatedAt = new Date(Date.now() - 20 * 60_000).toISOString();
  harness.redis.store.set(
    `native-agent-heartbeat:execution:v1:${ids.executionId}`,
    JSON.stringify({
      version: 1,
      ...ids,
      agentId: agent.id,
      userId: agent.userId,
      sessionId: `session-${agent.id}`,
      claimedAt: claimedAt.toISOString(),
      previousHeartbeatAt,
      status: "running",
      mutationStarted: false,
      notificationDelivered: false,
      createdAt: staleUpdatedAt,
      updatedAt: staleUpdatedAt,
    }),
  );
  harness.messages.set(ids.userMessageId, {
    id: ids.userMessageId,
    sessionId: `session-${agent.id}`,
    role: "human",
    content: "prompt",
  });

  const result = await harness.run();
  assert.equal(raced, true);
  assert.equal(result.status, 200);
  assert.equal(agent.heartbeatAt.toISOString(), claimedAt.toISOString());
  assert.equal(harness.messages.has(ids.userMessageId), true);
  assert.equal(
    (await harness.execution.getHeartbeatExecution(ids.executionId)).status,
    "completed",
  );
});

test("pre-start error invalidates reserved execution before restoreClaim and blocks delayed start", async (t) => {
  const agent = {
    id: "agent-prestart-fail",
    userId: 10,
    displayName: "Prestart agent",
    heartbeatAt: null,
  };
  let capturedTurn = null;
  let capturedIds = null;
  const harness = createHarness(t, {
    agents: [agent],
    fetchImpl: async ({ options }) => {
      const payload = JSON.parse(options.body);
      capturedTurn = envelope.decodeHeartbeatTurnMessage(payload.message);
      capturedIds = {
        executionId: payload.heartbeat_execution_id,
        userMessageId: payload.user_message_id,
        assistantMessageId: payload.assistant_message_id,
        sessionId: payload.session_id,
      };
      return new Response("event: error\ndata: {\"content\":\"temporarily unavailable\"}\n\n", {
        status: 503,
      });
    },
  });

  harness.addNotification(agent.id);
  const result = await harness.run();
  assert.equal(result.status, 500);
  assert.equal(agent.heartbeatAt, null);
  assert.equal(harness.messages.has(capturedIds.userMessageId), false);
  const failIndex = harness.events.findIndex(
    (event) => event.type === "redis.cas" && event.status === "failed",
  );
  const rewindIndex = harness.events.findIndex(
    (event) => event.type === "agent.updateMany" && event.to === null,
  );
  assert.ok(failIndex >= 0 && rewindIndex > failIndex);

  const state = await harness.execution.getHeartbeatExecution(capturedIds.executionId);
  assert.equal(state.status, "failed");
  assert.equal(
    await harness.execution.verifyHeartbeatExecutionReservation({
      executionId: capturedIds.executionId,
      agentId: agent.id,
      claimedAt: capturedTurn.metadata.claimedAt,
    }),
    null,
  );
  await assert.rejects(
    harness.execution.startHeartbeatExecution({
      ...capturedIds,
      agentId: agent.id,
      userId: agent.userId,
      claimedAt: capturedTurn.metadata.claimedAt,
    }),
    /Heartbeat execution is failed/,
  );
});

test("pre-start error aborts restoreClaim if delayed stream started concurrently", async (t) => {
  const agent = {
    id: "agent-prestart-race",
    userId: 11,
    displayName: "Prestart race agent",
    heartbeatAt: null,
  };
  let capturedIds = null;
  let raced = false;
  const harness = createHarness(t, {
    agents: [agent],
    redisHooks: {
      beforeEval: async (key, _expected, nextRaw, store) => {
        if (raced) return;
        const parsed = JSON.parse(nextRaw);
        if (parsed.status !== "failed") return;
        raced = true;
        const current = JSON.parse(store.get(key));
        store.set(
          key,
          JSON.stringify({
            ...current,
            status: "running",
            mutationStarted: true,
            updatedAt: new Date().toISOString(),
          }),
        );
      },
    },
    fetchImpl: async ({ options }) => {
      const payload = JSON.parse(options.body);
      capturedIds = {
        executionId: payload.heartbeat_execution_id,
        userMessageId: payload.user_message_id,
      };
      return new Response("event: error\ndata: {\"content\":\"proxy 502\"}\n\n", {
        status: 502,
      });
    },
  });

  harness.addNotification(agent.id);
  await harness.run();
  assert.equal(raced, true);
  assert.notEqual(agent.heartbeatAt, null);
  assert.equal(harness.messages.has(capturedIds.userMessageId), true);
  assert.equal(
    (await harness.execution.getHeartbeatExecution(capturedIds.executionId)).status,
    "running",
  );
});

test("20 allowance-exhausted native agents advance heartbeatAt and never starve a healthy agent", async (t) => {
  const cappedAgents = Array.from({ length: 20 }, (_, index) => ({
    id: `capped-${index + 1}`,
    userId: 100 + index,
    displayName: `Capped ${index + 1}`,
    heartbeatAt: null,
  }));
  const healthyAgent = {
    id: "healthy-21",
    userId: 200,
    displayName: "Healthy 21",
    heartbeatAt: new Date("2026-10-01T11:00:00.000Z"),
  };
  const wokenHealthy = [];
  const harness = createHarness(t, {
    agents: [...cappedAgents, healthyAgent],
    fetchImpl: async ({ options, execution, messages }) => {
      const payload = JSON.parse(options.body);
      const turn = envelope.decodeHeartbeatTurnMessage(payload.message);
      const agentId = turn.metadata.agentId;
      await execution.startHeartbeatExecution({
        executionId: payload.heartbeat_execution_id,
        agentId,
        userId: agentId === healthyAgent.id ? healthyAgent.userId : Number(agentId.split("-")[1]) + 99,
        sessionId: payload.session_id,
        userMessageId: payload.user_message_id,
        assistantMessageId: payload.assistant_message_id,
        claimedAt: turn.metadata.claimedAt,
      });
      if (agentId === healthyAgent.id) {
        wokenHealthy.push(agentId);
        messages.set(payload.assistant_message_id, {
          id: payload.assistant_message_id,
          sessionId: payload.session_id,
          role: "assistant",
          content: "<p>Handled inbox</p>",
        });
        await execution.completeHeartbeatExecution(payload.heartbeat_execution_id);
        return new Response("event: done\ndata: {\"status\":\"complete\"}\n\n");
      }
      await execution.failHeartbeatExecution(
        payload.heartbeat_execution_id,
        allowancePolicy.SHARED_AI_ALLOWANCE_EXCEEDED_MESSAGE,
      );
      return new Response(
        `event: error\ndata: ${JSON.stringify({
          content: allowancePolicy.SHARED_AI_ALLOWANCE_EXCEEDED_MESSAGE,
          allowancePeriod: "2026-10",
          allowanceTeamId: "team-capped",
        })}\n\n`,
      );
    },
  });

  for (const agent of cappedAgents) harness.addNotification(agent.id);
  harness.addNotification(healthyAgent.id);

  const firstTick = await harness.run();
  assert.equal(firstTick.status, 200);
  assert.equal(firstTick.body.agents, 20);
  assert.equal(firstTick.body.woken, 0);
  assert.equal(harness.deliveredNotices.length, 20);
  for (const agent of cappedAgents) {
    assert.equal(
      agent.heartbeatAt?.toISOString(),
      "2026-10-01T12:00:00.000Z",
      `capped agent ${agent.id} must advance heartbeatAt instead of rewinding to null`,
    );
    const ids = harness.execution.heartbeatExecutionIds(agent.id, agent.heartbeatAt);
    assert.equal(
      (await harness.execution.getHeartbeatExecution(ids.executionId)).status,
      "paused_allowance",
    );
  }
  assert.equal(wokenHealthy.length, 0);

  harness.advance();
  const secondTick = await harness.run();
  assert.equal(secondTick.status, 200);
  assert.equal(secondTick.body.woken, 1);
  assert.deepEqual(wokenHealthy, [healthyAgent.id]);
  assert.equal(healthyAgent.heartbeatAt.toISOString(), "2026-10-01T12:15:00.000Z");

  harness.advance();
  const thirdTick = await harness.run();
  assert.equal(thirdTick.status, 200);
  assert.deepEqual(thirdTick.body.failed, []);
  assert.equal(harness.deliveredNotices.length, 21);
  for (const agent of cappedAgents) {
    assert.equal(agent.heartbeatAt.toISOString(), "2026-10-01T12:30:00.000Z");
  }
});

test("daily allowance-exhausted native agent rotates without rewinding heartbeatAt or posting monthly notice", async (t) => {
  const agent = {
    id: "daily-capped-1",
    userId: 301,
    displayName: "Daily capped",
    heartbeatAt: null,
  };
  const harness = createHarness(t, {
    agents: [agent],
    fetchImpl: async ({ options, execution }) => {
      const payload = JSON.parse(options.body);
      const turn = envelope.decodeHeartbeatTurnMessage(payload.message);
      await execution.startHeartbeatExecution({
        executionId: payload.heartbeat_execution_id,
        agentId: agent.id,
        userId: agent.userId,
        sessionId: payload.session_id,
        userMessageId: payload.user_message_id,
        assistantMessageId: payload.assistant_message_id,
        claimedAt: turn.metadata.claimedAt,
      });
      await execution.failHeartbeatExecution(
        payload.heartbeat_execution_id,
        allowancePolicy.DAILY_AI_ALLOWANCE_EXCEEDED_MESSAGE,
      );
      return new Response(
        `event: error\ndata: ${JSON.stringify({
          content: allowancePolicy.DAILY_AI_ALLOWANCE_EXCEEDED_MESSAGE,
          allowancePeriod: "2026-10",
          allowanceTeamId: "team-free",
        })}\n\n`,
      );
    },
  });

  harness.addNotification(agent.id);
  const tick = await harness.run();
  assert.equal(tick.status, 200);
  assert.equal(agent.heartbeatAt?.toISOString(), "2026-10-01T12:00:00.000Z");
  assert.equal(harness.deliveredNotices.length, 0);
  const ids = harness.execution.heartbeatExecutionIds(agent.id, agent.heartbeatAt);
  assert.equal(
    (await harness.execution.getHeartbeatExecution(ids.executionId)).status,
    "paused_allowance",
  );
  assert.equal(harness.messages.has(ids.userMessageId), false);
});
