const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const tick = () => new Promise((resolve) => setImmediate(resolve));

function gatedCalls(names) {
  const started = [];
  const gates = Object.fromEntries(names.map((name) => [name, Promise.withResolvers()]));
  const call = (name) => {
    started.push(name);
    return gates[name].promise;
  };
  return { started, gates, call };
}

const project = { project: { id: 15, uniqueIdentifier: "HTPR" }, error: null };
const section = { section: { id: 4309, section_title: "Bugs" }, error: null };
const refusal = (status, message) => ({ project: null, section: null, error: { status, message } });

function proposalConfirm(t) {
  t.mock.method(console, "error", () => {});
  const calls = gatedCalls(["project", "role", "section"]);
  const created = [];
  const updates = [];
  const row = { id: "prop-1", status: "PENDING", taskId: null, targetProjectId: 15, targetSectionId: 4309, ticketTitle: "Rename", outcome: "Rename" };
  const { POST } = loadModule("src/app/api/agent-chat/[sessionId]/proposals/[proposalId]/route.ts", {
    "@/lib/planLimits": { isPlanLimitReachedError: () => false, planLimitResponse: () => ({ status: 403, body: {} }) },
    "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run(), prepareAgentScope: async () => {} },
    "@/lib/prisma": {
      default: {
        chatTicketProposal: {
          findFirst: async () => row,
          findUnique: async () => row,
          updateMany: async ({ data }) => ({ count: updates.push(data) }),
        },
      },
    },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/lib/agents/chatAccess": {
      sidebarChatProjectId: () => undefined,
      loadUserAgentChatSession: async () => ({ ok: true, agentId: "agent-1", session: { id: "s1", agent: { id: "agent-1", displayName: "Dev 5" } } }),
    },
    "@/lib/realtime/server": { AGENT_CHAT_EVENT: "changed", broadcast: async () => {}, userChannel: () => "user" },
    "@/lib/mcp/agents/scopes": { getAgentRole: () => calls.call("role") },
    "@/lib/mcp/tasks/services": { validateProjectAccess: () => calls.call("project"), getSectionForTask: () => calls.call("section") },
    "@/utils/controllers/tasks/createTaskCore": {
      createTaskCore: async (options) => {
        created.push(options);
        return { task: { id: 901 } };
      },
    },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/lib/agents/chatTicketProposal": { chatProposalDescriptionHtml: () => "", chatTicketProposalSelect: {}, serializeChatTicketProposal: (value) => value },
  });
  const send = () => POST(
    { headers: new Headers(), json: async () => ({ action: "confirm" }) },
    { params: Promise.resolve({ sessionId: "s1", proposalId: "prop-1" }) },
  );
  return { ...calls, created, updates, send };
}

test("proposal confirm starts all three checks together and creates only after every one passes", async (t) => {
  const { send, started, gates, created } = proposalConfirm(t);
  const pending = send();
  await tick();
  assert.deepEqual(started, ["project", "role", "section"]);
  gates.section.resolve(section);
  gates.role.resolve("write");
  await tick();
  assert.deepEqual(created, []);
  gates.project.resolve(project);
  assert.equal((await pending).status, 200);
  assert.deepEqual(created.map(({ projectId, sectionId }) => [projectId, sectionId]), [[15, 4309]]);
});

const down = new Error("lookup down");
const unnumbered = { project: { id: 15, uniqueIdentifier: null }, error: null };
const noBoard = refusal(404, "No board");
const noSection = refusal(404, "No section");
for (const [label, outcome, status, error, marksFailed] of [
  ["project refusal beats role and section failures", { project: noBoard, role: down, section: down }, 404, "No board", true],
  ["project failure beats a read role and section refusal", { project: down, role: "read", section: noSection }, 500, "Failed to update the proposal", false],
  ["missing identifier beats a read role", { project: unnumbered, role: "read", section: noSection }, 400, "This board cannot create numbered tickets", true],
  ["role failure beats a section refusal", { project, role: down, section: noSection }, 500, "Failed to update the proposal", false],
  ["read role beats a section failure", { project, role: "read", section: down }, 403, "This agent may only read, so it cannot create tickets", true],
  ["section refusal applies last", { project, role: "write", section: noSection }, 404, "No section", true],
  ["section failure is not swallowed", { project, role: "write", section: down }, 500, "Failed to update the proposal", false],
]) {
  test(`proposal confirm: ${label}`, async (t) => {
    const { send, gates, created, updates } = proposalConfirm(t);
    const pending = send();
    await tick();
    for (const name of ["section", "role", "project"]) {
      if (outcome[name] === down) gates[name].reject(down);
      else gates[name].resolve(outcome[name]);
      await tick();
    }
    const response = await pending;
    assert.equal(response.status, status);
    assert.equal((await response.json()).error, error);
    assert.equal(updates.some((data) => data.status === "FAILED"), marksFailed);
    assert.deepEqual(created, []);
  });
}

function reminder() {
  const calls = gatedCalls(["log", "finder", "access", "board"]);
  const saved = [];
  const tx = {
    $executeRaw: async () => 1,
    reminder: { findMany: async () => [], create: async ({ data }) => { saved.push(data.projectId); return data; } },
    notification: { updateMany: async () => ({ count: 0 }) },
  };
  const { POST } = loadModule("src/app/api/queues/inboxReminder/route.ts", {
    "@/lib/prisma": { default: { $transaction: async (run) => run(tx) } },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) },
    "@/utils/controllers/logs/quietPersonalLog": { logPersonal: () => calls.call("log") },
    "@/utils/controllers/reminders/reminderBoard": { reminderBoardFinder: () => calls.call("finder") },
    "@/utils/controllers/reminders/revision": { nextReminderRevision: () => new Date("2030-02-01T00:00:00.000Z") },
    "@/utils/controllers/tasks/assertTaskAccess": { userCanAccessTask: () => calls.call("access") },
    "@/utils/controllers/tasks/myTasksSnooze": { syncMyTasksSnoozeFromReminder: async () => {} },
    "@/utils/controllers/reminders/inboxReminderJobs": {
      cancelInboxReminderJob: async () => {},
      cancelInboxReminderRevisionJob: async () => {},
      cancelLegacyInboxReminderJobIfSafe: async () => {},
      scheduleInboxReminderJob: async () => {},
    },
  });
  const body = JSON.stringify({ taskId: 99, remindAt: "2030-01-02T00:00:00.000Z" });
  const headers = new Headers({ "content-type": "application/json" });
  const send = () => POST({ url: "http://localhost/api/queues/inboxReminder", headers, text: async () => body });
  return { ...calls, saved, send };
}

test("inbox reminder overlaps log with finder, then access with board", async () => {
  const { send, started, gates, call, saved } = reminder();
  const pending = send();
  await tick();
  assert.deepEqual(started, ["log", "finder"]);
  gates.finder.resolve(() => call("board"));
  gates.log.resolve();
  await tick();
  assert.deepEqual(started, ["log", "finder", "access", "board"]);
  gates.board.resolve(15);
  await tick();
  assert.deepEqual(saved, []);
  gates.access.resolve(true);
  assert.equal((await pending).status, 200);
  assert.deepEqual(saved, [15]);
});

test("inbox reminder stays forbidden when access or board is refused", async () => {
  for (const [allowed, settleBoard] of [[false, (gate) => gate.reject(down)], [false, (gate) => gate.resolve(15)], [true, (gate) => gate.resolve(null)]]) {
    const { send, gates, call, saved } = reminder();
    const pending = send();
    gates.log.resolve();
    gates.finder.resolve(() => call("board"));
    await tick();
    settleBoard(gates.board);
    await tick();
    gates.access.resolve(allowed);
    const response = await pending;
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { message: "Forbidden" });
    assert.deepEqual(saved, []);
  }
});
