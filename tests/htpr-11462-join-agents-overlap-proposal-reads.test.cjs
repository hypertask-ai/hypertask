const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const tick = () => new Promise((resolve) => setImmediate(resolve));
const chatTicketProposalSelect = { id: true, status: true, taskId: true };
const pendingRow = {
  id: "prop-1", status: "PENDING", taskId: null, targetProjectId: 15,
  targetSectionId: 4309, ticketTitle: "Rename", outcome: "Rename",
};
const returnedRow = { ...pendingRow, source: "returned" };
const rereadRow = { ...pendingRow, source: "reread" };

function proposalRoute(t, { returning, scope, find, project } = {}) {
  const logged = [];
  t.mock.method(console, "error", (...args) => logged.push(args.at(-1)));
  const calls = { started: [], returning: [], updateMany: [], rereads: 0, archived: [] };
  const chatTicketProposal = {
    findFirst: () => {
      calls.started.push("proposal");
      return find ? find() : Promise.resolve(pendingRow);
    },
    findUnique: async () => {
      calls.rereads += 1;
      return rereadRow;
    },
    updateMany: async (args) => {
      calls.updateMany.push(args);
      return { count: 1 };
    },
  };
  if (returning) {
    chatTicketProposal.updateManyAndReturn = async (args) => {
      calls.returning.push(args);
      return returning;
    };
  }
  const { POST } = loadModule("src/app/api/agent-chat/[sessionId]/proposals/[proposalId]/route.ts", {
    "@/lib/planLimits": { isPlanLimitReachedError: () => false, planLimitResponse: () => ({ status: 403, body: {} }) },
    "@/lib/auth/agentScope": {
      withAgentScopeRequest: (_request, run) => run(),
      prepareAgentScope: () => {
        calls.started.push("scope");
        return scope ? scope() : Promise.resolve();
      },
    },
    "@/lib/prisma": {
      default: { chatTicketProposal, task: { update: async (args) => { calls.archived.push(args); } } },
    },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/lib/agents/chatAccess": {
      sidebarChatProjectId: () => undefined,
      loadUserAgentChatSession: async () => ({ ok: true, agentId: "agent-1", session: { id: "s1", agent: { id: "agent-1", displayName: "Dev 5" } } }),
    },
    "@/lib/realtime/server": { AGENT_CHAT_EVENT: "changed", broadcast: async () => {}, userChannel: () => "user" },
    "@/lib/mcp/agents/scopes": { getAgentRole: async () => "write" },
    "@/lib/mcp/tasks/services": {
      validateProjectAccess: async () => project ?? { project: { id: 15, uniqueIdentifier: "HTPR" }, error: null },
      getSectionForTask: async () => ({ section: { id: 4309, section_title: "Bugs" }, error: null }),
    },
    "@/utils/controllers/tasks/createTaskCore": { createTaskCore: async () => ({ task: { id: 901 } }) },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/lib/agents/chatTicketProposal": {
      chatProposalDescriptionHtml: () => "",
      chatTicketProposalSelect,
      serializeChatTicketProposal: (value) => value,
    },
  });
  const send = (action) => POST(
    { headers: new Headers(), json: async () => ({ action }) },
    { params: Promise.resolve({ sessionId: "s1", proposalId: "prop-1" }) },
  );
  return { calls, logged, send };
}

test("scope preparation and the proposal lookup start before either resolves", async (t) => {
  const scope = Promise.withResolvers();
  const proposal = Promise.withResolvers();
  const { calls, send } = proposalRoute(t, {
    returning: [returnedRow], scope: () => scope.promise, find: () => proposal.promise,
  });
  const pending = send("dismiss");
  await tick();
  assert.deepEqual(calls.started, ["scope", "proposal"]);
  proposal.resolve(pendingRow);
  await tick();
  assert.equal(calls.returning.length, 0);
  scope.resolve();
  assert.equal((await pending).status, 200);
  assert.equal(calls.returning.length, 1);
});

for (const [label, find] of [
  ["a missing proposal", async () => null],
  ["a failed proposal lookup", async () => { throw new Error("lookup down"); }],
]) {
  test(`a scope failure beats ${label}`, async (t) => {
    const scopeError = new Error("scope down");
    const { calls, logged, send } = proposalRoute(t, {
      returning: [returnedRow], scope: async () => { throw scopeError; }, find,
    });
    const response = await send("dismiss");
    assert.equal(response.status, 500);
    assert.deepEqual(logged, [scopeError]);
    assert.equal(calls.returning.length, 0);
  });
}

const refused = { project: null, error: { status: 404, message: "No board" } };
for (const [label, action, project, status] of [
  ["dismiss", "dismiss", undefined, 200],
  ["confirm", "confirm", undefined, 200],
  ["a refused confirm", "confirm", refused, 404],
]) {
  test(`${label} answers with the returned row and skips the reread`, async (t) => {
    const { calls, send } = proposalRoute(t, { returning: [returnedRow], project });
    const response = await send(action);
    assert.equal(response.status, status);
    assert.equal((await response.json()).proposal.source, "returned");
    assert.equal(calls.returning.length, 1);
    assert.deepEqual(calls.returning[0].select, chatTicketProposalSelect);
    assert.equal(calls.rereads, 0);
    assert.equal(calls.archived.length, 0);
  });

  test(`${label} rereads when updateManyAndReturn is absent`, async (t) => {
    const { calls, send } = proposalRoute(t, { project });
    const response = await send(action);
    assert.equal(response.status, status);
    assert.equal((await response.json()).proposal.source, "reread");
    assert.equal(calls.rereads, 1);
  });
}

test("dismiss rereads when no row matched", async (t) => {
  const { calls, send } = proposalRoute(t, { returning: [] });
  const response = await send("dismiss");
  assert.equal(response.status, 200);
  assert.equal((await response.json()).proposal.source, "reread");
  assert.equal(calls.rereads, 1);
});

test("confirm archives the ticket and rereads when the attach matched no row", async (t) => {
  const { calls, send } = proposalRoute(t, { returning: [] });
  const response = await send("confirm");
  assert.equal(response.status, 409);
  assert.equal((await response.json()).proposal.source, "reread");
  assert.equal(calls.rereads, 1);
  assert.equal(calls.archived[0].data.status, "Archive");
});
