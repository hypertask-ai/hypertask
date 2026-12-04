const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const DAY_MS = 86_400_000;
const PAUSED = "Automatic summaries are paused for this month on the Free plan.";

let currentRedis;
let flagOwners = new Set();
let ownerLookupFails = false;
const FLAG_OWNER = 7925;
const FLAG_OWNER_TEAMS = new Set(["flag-team", "byok-team", "comped-pro-team", "guest-team"]);
const SAVED_PLANS = { "byok-team": "BYOK", "comped-pro-team": "Pro", "guest-team": "BYOK" };
const stubs = {
  "@/lib/redis": { getRedis: async () => currentRedis },
  "@/lib/flags": {
    isFeatureEnabled: async (key, userId) => key === "htpr-7925-free-auto-ai-cap" && flagOwners.has(userId),
  },
  "@/lib/prisma": {
    default: {
      team: {
        findUnique: async ({ where }) => {
          if (ownerLookupFails) throw new Error("owner lookup unavailable");
          const comped = where.id === "comped-pro-team";
          return {
            googleAccount: { userId: FLAG_OWNER_TEAMS.has(where.id) ? FLAG_OWNER : 1 },
            compedUntil: comped ? new Date(Date.now() + 30 * DAY_MS) : null,
            compedPlan: comped ? "Pro" : null,
          };
        },
      },
      user: {
        findUnique: async ({ where }) => ({ uid: where.id === FLAG_OWNER && guestOwner ? "guest_7925" : `user_${where.id}` }),
      },
    },
  },
};
let guestOwner = false;
const policyStubs = {
  ...stubs,
  "@/app/api/ai/_lib/planGate": { storePlanIdForProject: async (_projectId, teamId) => SAVED_PLANS[teamId] ?? "Free" },
};

function fakeRedis() {
  const values = new Map();
  const reservations = new Map();
  const expiries = new Map();
  const live = (key) => values.has(key) && (expiries.get(key) ?? Infinity) > Date.now();
  return {
    reservations,
    values,
    exists: async (key) => (live(key) ? 1 : 0),
    get: async (key) => (live(key) ? values.get(key) : null),
    del: async (key) => (values.delete(key) ? 1 : 0),
    set: async (key, value, ...options) => {
      if (options.includes("NX") && live(key)) return null;
      values.set(key, String(value));
      const ex = options.indexOf("EX");
      if (ex >= 0) expiries.set(key, Date.now() + Number(options[ex + 1]) * 1000);
      else expiries.delete(key);
      return "OK";
    },
    eval: async (_script, keyCount, committedKey, reservationsKey, ...args) => {
      if (keyCount === 5 && args.length === 9) {
        const [
          initializedKey,
          pendingKey,
          legacySystemObservedKey,
          observedTotal,
          observedVisible,
          observedSystem,
          observedLegacySystem,
          initializedAt,
        ] = args.map(String);
        if (values.has(initializedKey)) return 0;
        const legacyCommitted = Number(values.get(committedKey) ?? 0);
        values.set(initializedKey, initializedAt);
        values.set(committedKey, observedVisible);
        values.set(reservationsKey, String(observedSystem));
        values.set(
          pendingKey,
          String(Math.max(legacyCommitted - Number(observedTotal), 0)),
        );
        values.set(legacySystemObservedKey, observedLegacySystem);
        return 1;
      }
      if (keyCount === 5 && args.length === 6) {
        const [
          pendingKey,
          legacySystemObservedKey,
          completedKey,
          currentLegacySystem,
          ,
          finalReconciliation,
        ] = args.map(String);
        const previousSystem = Number(values.get(legacySystemObservedKey) ?? 0);
        const delta = Math.max(Number(currentLegacySystem) - previousSystem, 0);
        const pending = Number(values.get(pendingKey) ?? 0);
        const fromPending = Math.min(pending, delta);
        const fromVisible = Math.min(
          Number(values.get(committedKey) ?? 0),
          delta - fromPending,
        );
        values.set(pendingKey, String(pending - fromPending));
        values.set(
          committedKey,
          String(Number(values.get(committedKey) ?? 0) - fromVisible),
        );
        values.set(
          reservationsKey,
          String(
            Number(values.get(reservationsKey) ?? 0) +
              fromPending +
              fromVisible,
          ),
        );
        values.set(legacySystemObservedKey, currentLegacySystem);
        if (finalReconciliation === "1") values.set(completedKey, "1");
        return fromPending + fromVisible;
      }
      if (keyCount === 4 && args.length === 7) {
        const [, , member, amount] = args.map(String);
        const removed =
          reservations.get(reservationsKey)?.delete(member) ?? false;
        if (!removed) return 0;
        values.set(
          committedKey,
          String(Number(values.get(committedKey) ?? 0) + Number(amount)),
        );
        return 1;
      }
      const [
        pendingKey,
        ,
        now,
        requested,
        cap,
        expiresAt,
        member,
        ,
        includePending,
      ] = args.map(String);
      const active = reservations.get(reservationsKey) ?? new Map();
      for (const [id, expiry] of active) {
        if (expiry <= Number(now)) {
          values.set(
            committedKey,
            String(
              Number(values.get(committedKey) ?? 0) +
                Number(id.split("|").at(-1)),
            ),
          );
          active.delete(id);
        }
      }
      const reserved = [...active.keys()].reduce(
        (total, id) => total + Number(id.split("|").at(-1)),
        0,
      );
      const committed = Number(values.get(committedKey) ?? 0);
      const pending =
        includePending === "1" ? Number(values.get(pendingKey) ?? 0) : 0;
      if (committed + reserved + pending + Number(requested) > Number(cap)) {
        return 0;
      }
      active.set(member, Number(expiresAt));
      reservations.set(reservationsKey, active);
      return 1;
    },
    zrem: async (key, member) => {
      reservations.get(key)?.delete(member);
      return 1;
    },
  };
}

const { createSharedAllowanceMiddleware, systemLaneCapUsd, SYSTEM_AI_ALLOWANCE_MULTIPLIER } = loadModule("src/app/api/ai/_lib/sharedAllowance.ts", stubs);
const { boardHasRecentHumanActivity, recordHumanBoardActivity, HUMAN_BOARD_ACTIVITY_DAYS } = loadModule("src/lib/ai/humanBoardActivity.ts", stubs);
const policy = loadModule("src/lib/aiAllowancePolicy.ts", stubs);

const originalFetch = global.fetch;
test.before(() => {
  global.fetch = async (url) => {
    const value = String(url);
    if (value.endsWith("/models")) {
      return new Response(JSON.stringify({ data: [{ id: "test/summary", pricing: { input: "0", output: "0.00005" } }] }));
    }
    if (value.includes("/report?")) return new Response(JSON.stringify({ results: [] }));
    throw new Error(`Unexpected fetch ${value}`);
  };
});
test.after(() => { global.fetch = originalFetch; });

let nextBoard = 7900;
function freshBoard() {
  nextBoard += 1;
  return nextBoard;
}

function middleware({ fundingSource = "shared", allowanceUsd = 1, flagOn }) {
  return createSharedAllowanceMiddleware({
    allowanceUsd,
    fundingSource,
    gatewayApiKey: "vck_shared",
    modelSlug: "test/summary",
    ...(fundingSource === "shared" ? { freeAutomaticLimits: async () => flagOn } : {}),
  });
}

function automaticCall(wrapped, { team, board }) {
  return wrapped.wrapGenerate({
    params: {
      maxOutputTokens: 10_000,
      prompt: [{ role: "user", content: [{ type: "text", text: "summarize" }] }],
      providerOptions: { gateway: { tags: ["summary", "included-with-hypertask", `team:${team}`, ...(board ? [`board:${board}`] : [])] } },
    },
    model: {},
    doStream: async () => { throw new Error("unused"); },
    doGenerate: async () => ({
      content: [],
      finishReason: { unified: "stop", raw: "stop" },
      usage: { inputTokens: { total: 0 }, outputTokens: { total: 10_000 } },
      warnings: [],
    }),
  });
}

async function runUntilRefused(wrapped, args, limit = 30) {
  for (let runs = 0; runs < limit; runs += 1) {
    try {
      await automaticCall(wrapped, args);
    } catch (error) {
      return { runs, error };
    }
  }
  return { runs: limit, error: null };
}

function withClock(t, iso) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(iso).getTime() });
  return (next) => t.mock.timers.setTime(new Date(next).getTime());
}

test("cap math: Free automatic AI drops to $2 only when limited; everything else keeps 10x", () => {
  assert.equal(policy.FREE_TEAM_AUTOMATIC_AI_ALLOWANCE_USD, 2);
  assert.equal(SYSTEM_AI_ALLOWANCE_MULTIPLIER, 10);
  assert.equal(systemLaneCapUsd(1, true), 2);
  assert.equal(systemLaneCapUsd(1, false), 10);
  assert.equal(systemLaneCapUsd(40, false), 400);
});

test("flag on: Free automatic AI stops at $2 this month and resumes next month", async (t) => {
  const setTime = withClock(t, "2026-12-02T10:00:00.000Z");
  currentRedis = fakeRedis();
  const board = freshBoard();
  await recordHumanBoardActivity(board, { source: "better-auth" });
  const wrapped = middleware({ flagOn: true });

  const { runs, error } = await runUntilRefused(wrapped, { team: "free-on", board });
  assert.equal(runs, 3, "three $0.50 summaries fit under $2; the fourth would cross it");
  assert.equal(error.name, "SharedAiAllowanceExceededError");
  assert.equal(error.message, PAUSED);
  const systemSpend = [...currentRedis.values].find(([key]) => key === "ai-allowance:2026-12:free-on:system:committed");
  assert.equal(Number(systemSpend[1]), 1_500_000);

  setTime("2027-01-01T00:05:00.000Z");
  await recordHumanBoardActivity(board, { source: "better-auth" }, Date.now() + 2 * 3_600_000);
  await automaticCall(wrapped, { team: "free-on", board });
});

test("flag off: Free automatic AI keeps the $10 cap and the existing message", async (t) => {
  withClock(t, "2026-12-02T10:00:00.000Z");
  currentRedis = fakeRedis();
  const wrapped = middleware({ flagOn: false });

  const { runs, error } = await runUntilRefused(wrapped, { team: "free-off", board: freshBoard() });
  assert.equal(runs, 19, "nineteen $0.50 summaries fit under $10");
  assert.equal(error.message, policy.SHARED_AI_ALLOWANCE_EXCEEDED_MESSAGE);
});

test("paid teams are unchanged: no $2 cap and no board check", async (t) => {
  withClock(t, "2026-12-02T10:00:00.000Z");
  currentRedis = fakeRedis();
  const wrapped = middleware({ fundingSource: "managed", allowanceUsd: 40, flagOn: true });
  const board = freshBoard();
  for (let call = 0; call < 6; call += 1) await automaticCall(wrapped, { team: "paid", board });
  assert.equal(await boardHasRecentHumanActivity(board), false);
});

test("flag on: automatic AI runs only on boards a person used in the last 14 days", async (t) => {
  const setTime = withClock(t, "2026-12-02T10:00:00.000Z");
  currentRedis = fakeRedis();
  const wrapped = middleware({ flagOn: true });
  const board = freshBoard();

  await assert.rejects(automaticCall(wrapped, { team: "free-board", board }), (error) =>
    error.name === "SharedAiAllowanceExceededError" && error.message === policy.FREE_AUTOMATIC_AI_IDLE_BOARD_MESSAGE);

  await recordHumanBoardActivity(board, { agentId: "agent-1", source: "better-auth" });
  await recordHumanBoardActivity(board, { source: "cli-bearer" });
  await assert.rejects(automaticCall(wrapped, { team: "free-board", board }), /paused on this board/);

  await recordHumanBoardActivity(board, { source: "better-auth" });
  await automaticCall(wrapped, { team: "free-board", board });

  setTime(Date.now() + (HUMAN_BOARD_ACTIVITY_DAYS - 1) * DAY_MS);
  await automaticCall(wrapped, { team: "free-board", board });

  setTime(Date.now() + 2 * DAY_MS);
  await assert.rejects(automaticCall(wrapped, { team: "free-board", board }), /paused on this board/);

  await recordHumanBoardActivity(board, { source: "legacy" }, Date.now());
  await automaticCall(wrapped, { team: "free-board", board });
});

test("flag on: automatic AI without a board tag is capped but not board-gated", async (t) => {
  withClock(t, "2026-12-02T10:00:00.000Z");
  currentRedis = fakeRedis();
  await automaticCall(middleware({ flagOn: true }), { team: "free-slack" });
});

test("flag off: idle and agent-only boards keep running automatic AI", async (t) => {
  withClock(t, "2026-12-02T10:00:00.000Z");
  currentRedis = fakeRedis();
  const board = freshBoard();
  await recordHumanBoardActivity(board, { agentId: "agent-1" });
  await automaticCall(middleware({ flagOn: false }), { team: "free-off-board", board });
});

test("manual AI on a Free team keeps its $1 allowance under the flag", async (t) => {
  withClock(t, "2026-12-02T10:00:00.000Z");
  currentRedis = fakeRedis();
  const wrapped = middleware({ flagOn: true });
  const call = () => wrapped.wrapGenerate({
    params: {
      maxOutputTokens: 10_000,
      prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      providerOptions: { gateway: { tags: ["chat", "team:free-manual", "user:5", `board:${freshBoard()}`] } },
    },
    model: {},
    doStream: async () => { throw new Error("unused"); },
    doGenerate: async () => ({ content: [], finishReason: { unified: "stop", raw: "stop" },
      usage: { inputTokens: { total: 0 }, outputTokens: { total: 10_000 } }, warnings: [] }),
  });
  await call();
  await assert.rejects(call(), (error) => error.message === policy.SHARED_AI_ALLOWANCE_EXCEEDED_MESSAGE);
});

test("paused messages never show dollar amounts or numbers", () => {
  for (const message of [policy.FREE_AUTOMATIC_AI_PAUSED_MESSAGE, policy.FREE_AUTOMATIC_AI_IDLE_BOARD_MESSAGE]) {
    assert.doesNotMatch(message, /[$€£]|\d|usd|dollar/i);
    assert.match(message, /^Automatic summaries are paused/);
  }
  assert.equal(policy.FREE_AUTOMATIC_AI_PAUSED_MESSAGE, PAUSED);
});

test("only people mark a board active; agents and CLI tokens never do", async () => {
  currentRedis = fakeRedis();
  const board = freshBoard();
  await recordHumanBoardActivity(board, { agentId: "agent-9" });
  await recordHumanBoardActivity(board, { source: "cli-bearer" });
  await recordHumanBoardActivity("not-a-board", { source: "better-auth" });
  assert.equal(await boardHasRecentHumanActivity(board), false);
  await recordHumanBoardActivity(String(board), { source: "better-auth" });
  assert.equal(await boardHasRecentHumanActivity(board), true);
});

test("a person opening a task detail page directly marks its board active; agents and CLI tokens do not", async () => {
  currentRedis = fakeRedis();
  const board = freshBoard();
  const background = [];
  const { markTaskRead } = loadModule("src/utils/controllers/tasks/markRead.ts", {
    ...stubs,
    "@/lib/prisma": {
      default: {
        taskReadState: { upsert: async () => ({ lastReadAt: new Date() }) },
        task: { findFirst: async ({ select }) => (select.projectId ? { userId: 1, projectId: board } : { userId: 1 }) },
      },
    },
    "@vercel/functions": { waitUntil: (work) => background.push(work) },
    "@/app/api/ai/_lib/taskSummaryFreshness": { requestTaskSummaryRefreshOnView: async () => "scheduled" },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
  });
  const open = async (viewer) => {
    assert.equal((await markTaskRead(55, 3, viewer)).status, 200);
    await Promise.all(background.splice(0));
  };

  await open({ userId: 3, agentId: "agent-1", source: "better-auth" });
  await open({ userId: 3, source: "cli-bearer" });
  await open(undefined);
  assert.equal(await boardHasRecentHumanActivity(board), false);

  await open({ userId: 3, source: "better-auth" });
  assert.equal(await boardHasRecentHumanActivity(board), true);
});

test("flag on: a direct /detail load records a person's board visit before the summary refresh; guests, agents, CLI tokens and flag off do not", async () => {
  currentRedis = fakeRedis();
  const board = freshBoard();
  const order = [];
  let principal;
  let ownerFlagOn = true;
  const activityStubs = {
    ...stubs,
    "next/headers": { headers: async () => new Headers() },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => principal },
  };
  const { recordDetailPageBoardActivity } = loadModule("src/lib/ai/detailPageBoardActivity.ts", {
    ...activityStubs,
    "@/lib/ai/humanBoardActivity": {
      recordHumanBoardActivity: async (...args) => {
        await new Promise((resolve) => setImmediate(resolve));
        await recordHumanBoardActivity(...args);
        order.push("activity");
      },
    },
  });
  const viewer = { id: 3, uid: "user_3" };
  const { default: Page } = loadModule("src/app/detail/[...slug]/page.tsx", {
    ...activityStubs,
    "./TaskDetailComp": { default: () => null },
    "@/utils/controllers/taskDetail/load": {
      fetchCommentsForSlug: async () => [],
      fetchTaskDetail: async () => ({ id: 55, userId: 1, projectId: board, project: { team: { googleAccount: { userId: FLAG_OWNER } } } }),
      findTaskNumberAlias: async () => null,
      findTaskByTicketNumber: async () => null,
      parseDetailSlug: () => ({ projectId: board, uniqueIndex: 1 }),
      parseProjectSlug: () => board,
    },
    "@/lib/auth/serverUser": { getServerCookieUser: async () => viewer, requireServerCookieUser: async () => viewer },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
    "@/lib/flags": {
      HTPR_6868_TICKET_PREFIX_FLAG: "htpr-6868-ticket-prefix",
      HTPR_7611_COMMENTS_FOLD_FROM_FIRST_PAINT_FLAG: "htpr-7611-comments-fold",
      HTPR_7848_SUMMARY_ON_VIEW_FLAG: "htpr-7848-summary-on-view",
      HTPR_7925_FREE_AUTO_AI_CAP_FLAG: "htpr-7925-free-auto-ai-cap",
      isFeatureEnabled: async (key, userId) => key === "htpr-7848-summary-on-view" ||
        (key === "htpr-7925-free-auto-ai-cap" && userId === FLAG_OWNER && ownerFlagOn),
    },
    "next/navigation": { redirect: () => { throw new Error("unexpected redirect"); } },
    "@/lib/prisma": { default: {} },
    "@/lib/contexts/TaskDetail/TaskProvider": { TasksProvider: () => null },
    "@/lib/contexts/TaskDetail/FollowersProvider": { FollowersProvider: () => null },
    "@/utils/helperFunctions/TaskDetail": { processComments: () => ({}) },
    "@/utils/controllers/users/fetch_preferences": {
      fetchUserPreferenceController: async () => ({ res: { commentsStacked: false, scrollSetting: "Bottom", shareReadReceipts: false } }),
    },
    "@prisma/client": {},
    "@/utils/controllers/tasks/markRead": { getTaskReadStateLastReadAt: async () => null },
    "@/utils/controllers/comments/readReceipts": { filterCommentReadReceipts: async () => [] },
    "@/lib/agentRuns/service": { listTaskAgentRunActivities: async () => [] },
    "@/app/api/ai/_lib/taskSummaryFreshness": { requestTaskSummaryRefreshOnView: async () => { order.push("summary"); return "scheduled"; } },
    "@vercel/functions": { waitUntil: () => undefined },
    "@/lib/ai/detailPageBoardActivity": { recordDetailPageBoardActivity },
    "../../unauthorized/page": { default: () => null },
    "@/lib/auth/accountSwitchRedirect": { switchToSiblingAccount: async () => {} },
  });
  const open = async () => {
    order.length = 0;
    await Page({ params: Promise.resolve({ slug: [`project-${board}`, "1"] }), searchParams: Promise.resolve({}) });
  };

  for (const visitor of [
    { session: { userId: 3, source: "better-auth" }, flagOff: true },
    { session: { userId: 3, agentId: "agent-1", source: "better-auth" } },
    { session: { userId: 3, source: "cli-bearer" } },
    { session: null },
    { session: { userId: 4, source: "better-auth" } },
    { session: { userId: 3, source: "better-auth" }, uid: "guest_3" },
  ]) {
    principal = visitor.session;
    viewer.uid = visitor.uid ?? "user_3";
    ownerFlagOn = !visitor.flagOff;
    await open();
    assert.deepEqual(order.filter((step) => step === "summary"), ["summary"]);
    assert.equal(await boardHasRecentHumanActivity(board), false);
  }

  principal = { userId: 3, source: "better-auth" };
  viewer.uid = "user_3";
  ownerFlagOn = true;
  await open();
  assert.deepEqual(order, ["activity", "summary"]);
  assert.equal(await boardHasRecentHumanActivity(board), true);
});

test("the flag is read for the team owner and fails closed to Off", async () => {
  const { freeAutomaticAiLimitsEnabled } = loadModule("src/app/api/ai/_lib/planAllowancePolicy.ts", policyStubs);
  flagOwners = new Set([FLAG_OWNER]);
  assert.equal(await freeAutomaticAiLimitsEnabled("flag-team"), true);
  assert.equal(await freeAutomaticAiLimitsEnabled("other-team"), false);
  ownerLookupFails = true;
  assert.equal(await freeAutomaticAiLimitsEnabled("missing-team"), false);
  ownerLookupFails = false;
  flagOwners = new Set();
});

test("flag on: BYOK and comped Pro teams on the shared key are paid, so no $2 cap and no board check", async (t) => {
  withClock(t, "2026-12-02T10:00:00.000Z");
  const planPolicy = loadModule("src/app/api/ai/_lib/planAllowancePolicy.ts", policyStubs);
  flagOwners = new Set([FLAG_OWNER]);
  try {
    for (const team of ["byok-team", "comped-pro-team"]) {
      currentRedis = fakeRedis();
      assert.equal(await planPolicy.freeAutomaticAiLimitsEnabled(team), false, team);
      const wrapped = createSharedAllowanceMiddleware({
        allowanceUsd: 1,
        fundingSource: "shared",
        gatewayApiKey: "vck_shared",
        modelSlug: "test/summary",
        freeAutomaticLimits: planPolicy.freeAutomaticAiLimitsEnabled,
      });
      const board = freshBoard();
      for (let call = 0; call < 6; call += 1) await automaticCall(wrapped, { team, board });
      assert.equal(await boardHasRecentHumanActivity(board), false, `${team} ran $3 on an idle board`);
    }

    currentRedis = fakeRedis();
    assert.equal(await planPolicy.freeAutomaticAiLimitsEnabled("flag-team"), true);
    const free = createSharedAllowanceMiddleware({
      allowanceUsd: 1,
      fundingSource: "shared",
      gatewayApiKey: "vck_shared",
      modelSlug: "test/summary",
      freeAutomaticLimits: planPolicy.freeAutomaticAiLimitsEnabled,
    });
    await assert.rejects(automaticCall(free, { team: "flag-team", board: freshBoard() }), /paused on this board/);
  } finally {
    flagOwners = new Set();
  }
});

test("flag on: a guest demo owner is Free even with a saved BYOK plan", async () => {
  const planPolicy = loadModule("src/app/api/ai/_lib/planAllowancePolicy.ts", policyStubs);
  flagOwners = new Set([FLAG_OWNER]);
  guestOwner = true;
  try {
    assert.equal(await planPolicy.freeAutomaticAiLimitsEnabled("guest-team"), true);
  } finally {
    guestOwner = false;
    flagOwners = new Set();
  }
});

test("flag definition is Owner + QA money-risk with charge evidence", () => {
  const definition = loadModule("src/lib/flags/definitions/htpr-7925-free-auto-ai-cap.ts", stubs).default;
  assert.equal(definition.key, "htpr-7925-free-auto-ai-cap");
  assert.equal(definition.kind, "improvement");
  assert.equal(definition.defaultMode, "OWNER_AND_QA");
  assert.equal(definition.shippedOn, "2026-12-02");
  assert.equal(definition.releaseRisk.highRisk, "money");
  assert.equal(definition.releaseRisk.harmEvidence.harm, "charge");
});
