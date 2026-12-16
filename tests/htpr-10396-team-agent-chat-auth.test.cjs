const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const OWNER = 6;
const TEAMMATE = 7;
const OUTSIDER = 8;
const INVITED = 9;
const noop = async () => {};

function matches(row, where = {}) {
  if (row == null) return false;
  return Object.entries(where).every(([key, value]) => {
    if (value === undefined) return true;
    if (key === "AND") return value.every((clause) => matches(row, clause));
    if (key === "OR") return value.some((clause) => matches(row, clause));
    if (key === "NOT") return !matches(row, value);
    if (key === "__visibleTo") return row.userId === value || row.visibility === "TEAM";
    const actual = row[key];
    if (value === null) return actual === null || actual === undefined;
    if (value instanceof Date || typeof value !== "object") return actual === value;
    if ("in" in value) return value.in.includes(actual);
    if ("not" in value) return actual !== value.not;
    if ("some" in value) return (actual ?? []).some((item) => matches(item, value.some));
    return matches(actual, value);
  });
}

function fixture({ chat = "shared", stale = false, elicitation = false } = {}) {
  const now = new Date("2026-12-16T10:00:00.000Z");
  const team = { id: "team-1", members: [{ userId: OWNER, status: "Accepted" }, { userId: TEAMMATE, status: "Accepted" }, { userId: INVITED, status: "Invited" }] };
  const owner = { id: OWNER, email: "owner@example.test", displayName: "Owner", photoURL: null };
  const agent = {
    id: chat === "shared" ? "team-agent" : "personal-agent", displayName: chat === "shared" ? "Team runner" : "Personal runner",
    userId: OWNER, visibility: chat === "shared" ? "TEAM" : "PRIVATE", revokedAt: null, crossTeamHomeTeamId: null, user: owner,
  };
  const session = {
    id: `${chat}-session`, userId: OWNER, agentId: agent.id, agent,
    teamId: chat === "shared" ? team.id : null, team: chat === "shared" ? team : null,
    title: chat === "shared" ? "Shared chat" : "Personal chat",
  };
  const messages = [{ id: "human-1", sessionId: session.id, session, role: "human", content: "hello", isDelivered: true, createdAt: stale ? new Date(0) : now, authorUserId: OWNER }];
  const run = {
    id: "run-1", agentId: agent.id, agent, taskId: null, task: null, chatSessionId: session.id, chatSession: session,
    chatPromptMessageId: "human-1", trigger: "CHAT", status: "ACTIVE", createdAt: now, lastActivityAt: now, stoppedById: null,
  };
  const runs = [run];
  const activity = {
    id: "elicitation-1", runId: run.id, type: "ELICITATION", text: "Pick one", link: null,
    options: [{ value: "yes", label: "Yes" }], selectedValue: null, selectedLabel: null, selectedAt: null, selectedById: null, createdAt: now,
  };
  const activities = elicitation ? [activity] : [];
  const sessions = [session];
  const choose = (rows, where) => rows.filter((row) => matches(row, where));
  const prisma = {
    $transaction: async (callback) => typeof callback === "function" ? callback(prisma) : Promise.all(callback),
    $queryRaw: async (strings, ...values) => strings.join("?").includes("FOR UPDATE")
      ? choose(sessions, { id: values[0], agentId: { not: null } }).map(({ id }) => ({ id }))
      : [],
    chatSession: {
      findFirst: async ({ where, select }) => {
        const row = sessions.find((item) => matches(item, where));
        if (!row) return null;
        if (!select?.messages) return row;
        return {
          messages: messages.filter((item) => item.sessionId === row.id).sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id)).slice(0, 1),
          agentRuns: runs.filter((item) => item.chatSessionId === row.id && ["ACTIVE", "STALE"].includes(item.status)).slice(0, 1).map((item) => ({
            ...item,
            activities: activities.filter((entry) => entry.runId === item.id && entry.type === "ELICITATION" && entry.selectedAt === null).slice(0, 1),
          })),
        };
      },
      update: async ({ data }) => Object.assign(session, data),
    },
    chatMessage: {
      findFirst: async ({ where }) => messages.find((item) => matches(item, where)) ?? null,
      createMany: async ({ data }) => {
        const fresh = data.filter((item) => !messages.some((entry) => entry.replyToMessageId === item.replyToMessageId));
        messages.push(...fresh.map((item, index) => ({ id: `marker-${messages.length + index}`, ...item })));
        return { count: fresh.length };
      },
      create: async ({ data }) => {
        const row = { id: `message-${messages.length}`, ...data };
        messages.push(row);
        return row;
      },
    },
    agentRun: {
      findFirst: async ({ where }) => runs.find((item) => matches(item, where)) ?? null,
      updateMany: async ({ where, data }) => {
        const rows = choose(runs, where);
        rows.forEach((item) => Object.assign(item, data));
        return { count: rows.length };
      },
    },
    agentRunActivity: {
      findFirst: async ({ where }) => activities.find((item) => matches(item, where)) ?? null,
      findUnique: async ({ where }) => activities.find((item) => item.id === where.id) ?? null,
      updateMany: async ({ where, data }) => {
        const rows = choose(activities, where);
        rows.forEach((item) => Object.assign(item, data));
        return { count: rows.length };
      },
    },
  };
  return { prisma, agent, session, run, activity, messages };
}

function loadServices(prisma) {
  const events = { stopped: [], deliveries: [], prompted: [] };
  const stubs = {
    "@/lib/prisma": { default: prisma },
    "@/lib/agentWebhooks/outbox": {
      persistAgentRunStoppedWebhook: async (_tx, input) => (events.stopped.push(input), "stopped-delivery"),
      publishAgentWebhookDeliveries: async (ids) => events.deliveries.push(...ids),
      persistAgentWebhookEvent: async (_tx, input) => (events.prompted.push(input), "prompt-delivery"),
    },
    "@/lib/agents/chatBroadcast": { broadcastChatSession: noop },
    "@/lib/agentStatus/boardRefresh": { refreshBoardForAgentRun: noop },
    "@/lib/realtime/server": { AGENT_CHAT_EVENT: "agent-chat:changed", broadcast: noop, broadcastTaskComment: noop, userChannel: (id) => `user-${id}` },
    "@/lib/mcp/tasks/agentMutationFence": { lockAgentMutationFence: noop, lockTaskTeamScope: noop },
    "@/lib/mcp/auth": { validateMcpAuth: async () => null },
    "@/lib/auth/agentScope": { agentScopeEnforced: false, recordAgentBoardScopeMiss: () => {} },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => null },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}), getProjectWhere: () => ({}) },
    "@/utils/helperFunctions/toStoredHtml": { toStoredHtml: (text) => text },
    "@/lib/agents/visibility": { accessibleAgentWhere: (userId) => ({ __visibleTo: userId }) },
  };
  const cache = new Map();
  const chatTurn = loadModule("src/lib/agentRuns/chatTurn.ts", stubs, { cache });
  const service = loadModule("src/lib/agentRuns/service.ts", stubs, { cache });
  return { chatTurn, service, events };
}

const browser = (userId) => ({ userId, agentId: null, displayName: `User ${userId}`, source: "browser" });

test("an accepted teammate stops shared team-agent chat turns and runs", async () => {
  const f = fixture();
  const { chatTurn, service } = loadServices(f.prisma);
  assert.equal(await chatTurn.stopAgentChatTurn(browser(TEAMMATE), f.session.id), true);
  assert.equal(f.run.status, "STOPPED");
  assert.equal(f.run.stoppedById, TEAMMATE);
  const g = fixture();
  const { service: runService } = loadServices(g.prisma);
  const stopped = await runService.stopAgentRun(browser(TEAMMATE), g.run.id);
  assert.equal(stopped?.status, "stopped");
  assert.equal(g.run.stoppedById, TEAMMATE);
});

test("an accepted teammate reconciles an expired shared team-agent chat turn", async () => {
  const f = fixture({ stale: true });
  const { chatTurn } = loadServices(f.prisma);
  const turn = await chatTurn.readAgentChatTurn(browser(TEAMMATE), f.session.id);
  assert.ok(turn);
  assert.equal(turn.awaiting, false);
  assert.equal(f.run.status, "STOPPED");
  assert.equal(f.messages.at(-1).role, "assistant");
});

test("an accepted teammate answers a shared team-agent chat elicitation", async () => {
  const f = fixture({ elicitation: true });
  const { service, events } = loadServices(f.prisma);
  const result = await service.selectAgentRunActivity(browser(TEAMMATE), f.run.id, f.activity.id, "yes");
  assert.equal(result?.duplicate, false);
  assert.equal(f.activity.selectedValue, "yes");
  assert.equal(f.activity.selectedById, TEAMMATE);
  assert.equal(f.messages.at(-1).content, "Yes");
  assert.equal(f.messages.at(-1).authorUserId, TEAMMATE);
  assert.equal(events.prompted.length, 1);
});

for (const [label, chat, actor] of [
  ["a non-teammate on a shared chat", "shared", OUTSIDER],
  ["an invited non-member on a shared chat", "shared", INVITED],
  ["a teammate on a personal non-team chat", "personal", TEAMMATE],
  ["a non-owner on another owner's personal chat", "personal", OUTSIDER],
]) {
  test(`${label} cannot stop, reconcile, stop a run, or answer an elicitation`, async () => {
    const f = fixture({ chat, stale: true, elicitation: true });
    const { chatTurn, service } = loadServices(f.prisma);
    assert.equal(await chatTurn.stopAgentChatTurn(browser(actor), f.session.id), null);
    assert.equal(await chatTurn.readAgentChatTurn(browser(actor), f.session.id), null);
    assert.equal(await service.stopAgentRun(browser(actor), f.run.id), null);
    assert.equal(await service.selectAgentRunActivity(browser(actor), f.run.id, f.activity.id, "yes"), null);
    assert.equal(f.run.status, "ACTIVE");
    assert.equal(f.activity.selectedAt, null);
  });
}

test("chat service opens a shared team-agent chat for an accepted teammate and refuses an outsider", async () => {
  const f = fixture();
  const calls = [];
  const chatService = loadModule("src/lib/agents/chatService.ts", {
    "@/lib/prisma": { default: {
      agent: { findFirst: async () => f.agent },
      chatSession: {
        findUnique: async () => null,
        upsert: async ({ create }) => ({ id: "shared-session", teamId: create.teamId }),
        updateMany: async () => ({ count: 0 }),
      },
    } },
    "@/lib/agents/visibility": { accessibleAgentWhere: () => ({}) },
    "@/utils/controllers/agents/boardMembers": { getAgentTeamIds: async () => new Map([[f.agent.id, "team-1"]]) },
    "./chatAccess": {
      loadSidebarChatAgent: async (userId) => ([OWNER, TEAMMATE, OUTSIDER].includes(userId) ? f.agent : null),
      loadUserAgentChatSession: async ({ userId }) =>
        userId === OWNER || userId === TEAMMATE ? { ok: true, session: f.session, agentId: f.agent.id } : { ok: false, status: 404, error: "Session not found" },
      ensureChatParticipant: async (sessionId, userId) => calls.push([sessionId, userId]),
      userTeamIds: async (userId) => (userId === TEAMMATE ? ["team-1"] : []),
    },
  });
  const opened = await chatService.openAgentChat({ userId: TEAMMATE, agentId: f.agent.id, sidebarProjectId: 15 });
  assert.equal(opened.ok, true);
  assert.deepEqual(calls.at(-1), ["shared-session", TEAMMATE]);
  const refused = await chatService.openAgentChat({ userId: OUTSIDER, agentId: f.agent.id, sidebarProjectId: 15 });
  assert.equal(refused.ok, false);
  assert.equal(refused.status, 404);
});
