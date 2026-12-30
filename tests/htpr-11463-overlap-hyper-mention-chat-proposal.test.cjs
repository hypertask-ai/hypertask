const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const user = { id: 985, email: "qa@example.test", displayName: "QA" };
const quiet = { globals: { console: { error() {}, warn() {}, info() {} } } };

function gateSet(names) {
  const started = [];
  const calls = {};
  const gates = Object.fromEntries(names.map((name) => [name, Promise.withResolvers()]));
  const hold = (name) => (...args) => {
    started.push(name);
    calls[name] = args;
    return gates[name].promise;
  };
  const release = (outcomes) => {
    for (const [name, outcome] of Object.entries(outcomes)) {
      if (outcome instanceof Error) gates[name].reject(outcome);
      else gates[name].resolve(outcome);
    }
  };
  return { started, calls, hold, release };
}

async function settle() {
  for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setImmediate(resolve));
}

const sourceComment = { id: 10, text: "Stored comment text", createdAt: new Date(0), agentId: null };
const setupLookups = ["haiku", "immutable", "skills", "team", "usage"];
const readySetup = {
  immutable: true,
  usage: 42,
  team: { projectId: 15, settings: { enabled: true } },
  skills: { cleanedText: "Stored comment text" },
  haiku: true,
};

function mentionRoute() {
  const gated = gateSet(["task", "comment", ...setupLookups]);
  const { hold, started } = gated;
  const { POST } = loadModule("src/app/api/ai/hyper-mentioned/route.ts", {
    "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run() },
    "@/lib/net/downloadWithoutBrotli": {},
    "@/lib/errors/reportError": { reportError: async () => undefined },
    "@/app/api/ai/_lib/allowanceRefusal": { warnIfAllowanceRefused: () => null },
    "@/app/api/ai/_lib/currentTaskContext": { resolveAiUsageTaskId: hold("usage") },
    "@/app/api/ai/_lib/providerGate": { getProjectTeamProviderContext: hold("team") },
    "@/lib/systemModelLadder": { isAiFeatureEnabled: (_feature, settings) => settings.enabled },
    ai: {},
    "@/app/api/ai/_lib/planGate": { haiku55ModelEnabled: hold("haiku") },
    "@/app/api/ai/_lib/modelProvider": {},
    "@/lib/ai/prompts/registry": {},
    "@/lib/prisma": {
      default: {
        user: { findUnique: async () => user },
        task: { findFirst: hold("task") },
        comment: { findFirst: hold("comment") },
      },
    },
    "@/lib/ai/hyperAiConfirmation": { isUneditedHyperAiComment: hold("immutable") },
    "@/app/api/ai/_lib/editorAi": {
      getCurrentUserFromCookies: async () => user,
      errorMessage: (error) => error.message,
      selectTaskWriterModel: async () => {
        started.push("model");
        throw new Error("model selection reached");
      },
    },
    "@/utils/controllers/comments/createCommentService": {},
    "@/utils/controllers/comments/linkifyTicketRefs": {},
    "@/utils/controllers/comments/ticketRefLinker": {},
    "@/utils/helperFunctions/sanitizeRichHtml": {},
    "@/app/api/ai/_lib/skills": { resolveSkills: hold("skills") },
    "@/lib/aiModelOptions": { aiModelOptions: [], resolveAiModelMention: () => null },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 985 }) },
    "@/lib/auth/cookieIdentity": { verifyCookieIdentity: async () => ({ status: "verified", id: 985 }) },
    "@/lib/auth/session": { SESSION_COOKIE: "session" },
    "@/lib/mcp/auth": {},
    "@/app/api/ai/_lib/hyperAiTools": {},
  }, quiet);
  const send = () => POST(new NextRequest("https://app.hypertask.ai/api/ai/hyper-mentioned", {
    method: "POST",
    body: JSON.stringify({ projectId: 15, taskId: 42, text: "Client text", sourceType: "Comment", sourceCommentId: 10 }),
  }));
  return { ...gated, send };
}

test("hyper-mentioned overlaps the task and comment lookups, then all five setup lookups", async () => {
  const route = mentionRoute();
  const pending = route.send();
  await settle();
  assert.deepEqual([...route.started].sort(), ["comment", "task"]);
  route.release({ task: { id: 42, userId: 985 }, comment: sourceComment });
  await settle();
  assert.deepEqual(route.started.slice(2).sort(), setupLookups);
  assert.equal(route.calls.skills[0], sourceComment.text);
  assert.equal(route.calls.immutable[0].text, sourceComment.text);
  route.release(readySetup);
  const response = await pending;
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "model selection reached" });
  assert.equal(route.started.at(-1), "model");
});

for (const { name, task, comment, status, error } of [
  { name: "a missing task wins over a failed comment lookup", task: null, comment: new Error("comment failed"), status: 404, error: "Task not found in this project" },
  { name: "a missing task wins over a missing comment", task: null, comment: null, status: 404, error: "Task not found in this project" },
  { name: "a missing owner wins over a missing comment", task: { id: 42, userId: null }, comment: null, status: 400, error: "Task owner not found" },
  { name: "a missing comment is refused", task: { id: 42, userId: 985 }, comment: null, status: 403, error: "Source comment not found or access denied" },
]) {
  test(`hyper-mentioned: ${name} before any setup lookup`, async () => {
    const route = mentionRoute();
    const pending = route.send();
    await settle();
    route.release({ task, comment });
    const response = await pending;
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { error });
    assert.deepEqual([...route.started].sort(), ["comment", "task"]);
  });
}

for (const { name, setup, status, error } of [
  { name: "a failed origin check wins over a missing usage task", setup: { immutable: new Error("origin failed"), usage: null }, status: 500, error: "origin failed" },
  { name: "a missing usage task wins over failed later lookups", setup: { usage: null, team: new Error("team failed"), skills: new Error("skills failed") }, status: 400, error: "Task not found in this project" },
  { name: "a mismatched team wins over a disabled feature", setup: { team: { projectId: null, settings: { enabled: false } }, skills: new Error("skills failed") }, status: 404, error: "Task not found in this project" },
  { name: "a disabled feature wins over failed skills", setup: { team: { projectId: 15, settings: { enabled: false } }, skills: new Error("skills failed") }, status: 403, error: "This AI feature is turned off for your team" },
  { name: "failed skills win over a failed model check", setup: { skills: new Error("skills failed"), haiku: new Error("haiku failed") }, status: 500, error: "skills failed" },
]) {
  test(`hyper-mentioned: ${name}`, async () => {
    const route = mentionRoute();
    const pending = route.send();
    await settle();
    route.release({ task: { id: 42, userId: 985 }, comment: sourceComment });
    await settle();
    route.release({ ...readySetup, ...setup });
    const response = await pending;
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { error });
    assert.equal(route.started.includes("model"), false);
  });
}

const context = { user: { id: 6 }, agentId: "agent-1", teamScope: null };
const proposal = { outcome: "Rename the button", ticketTitle: "Rename the button", targetProjectId: 15, targetSectionId: 4309 };
const validationReads = ["project", "role", "section"];
const readyValidation = {
  role: null,
  project: { project: { id: 15, title: "Product" }, error: null },
  section: { section: { id: 4309, section_title: "Bugs" }, error: null },
};

function proposalRoute() {
  const gated = gateSet(validationReads);
  const { hold } = gated;
  const transactionReads = [];
  const proposals = [];
  const tx = {
    chatSession: { update: async () => ({}) },
    chatMessage: {
      findUnique: async (query) => {
        transactionReads.push(query);
        return null;
      },
      create: async ({ data }) => ({ id: "reply-1", createdAt: new Date(0), ...data }),
    },
    chatTicketProposal: {
      create: async ({ data }) => {
        proposals.push(data);
        return data;
      },
    },
  };
  const { POST } = loadModule("src/app/api/mcp/chat/sessions/[sessionId]/messages/route.ts", {
    "@/lib/agents/chatContentScope": {},
    "@/utils/controllers/projects/getAllIncludes": {},
    "@/lib/mcp/tasks/agentMutationFence": { TaskTeamScopeError: class extends Error {} },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      checkMcpRouteRateLimit: async () => null,
      validateMcpRouteAuth: async () => context,
    },
    "@/lib/mcp/idempotency/idempotentResponse": { withIdempotentResponse: async (_options, run) => run(() => {}) },
    "@/lib/prisma": {
      default: {
        chatMessage: { findFirst: async () => ({ id: "human-1" }), findUnique: async () => null },
        $transaction: async (work) => work(tx),
      },
    },
    "@/lib/agentRuns/model": { AGENT_CHAT_SYSTEM_MESSAGES: [], isAgentChatSystemMessage: () => false },
    "@/lib/agents/chatBroadcast": { broadcastChatSession: async () => {} },
    "@/lib/agents/agentChatActivity": {},
    "@/lib/agents/chatActivityFeed": {},
    "@/lib/mcp/agents/scopes": { requireRole: hold("role") },
    "@/lib/mcp/tasks/services": { validateProjectAccess: hold("project"), getSectionForTask: hold("section") },
    "@/lib/agents/chatTicketProposal": {
      chatTicketProposalSelect: {},
      parseChatTicketProposal: (value) => ({ proposal: value, error: null }),
      serializeChatTicketProposal: (row) => row ?? null,
    },
    "@/lib/agents/chatAccess": { loadAgentTokenChatSession: async () => ({ ok: true, session: { id: "session-1", userId: 6 } }) },
    "@/lib/agents/chatContext": {},
  });
  const send = () => POST(new Request("https://app.hypertask.ai/api/mcp/chat/sessions/session-1/messages", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: "Shall I open a ticket?", replyToMessageId: "human-1", proposal }),
  }), { params: Promise.resolve({ sessionId: "session-1" }) });
  return { ...gated, send, transactionReads, proposals };
}

test("chat proposal overlaps its three validation reads and narrows the transaction reread", async () => {
  const route = proposalRoute();
  const pending = route.send();
  await settle();
  assert.deepEqual([...route.started].sort(), validationReads);
  assert.deepEqual(route.calls.project, [15, 6, "agent-1", null]);
  assert.deepEqual(route.calls.section, [15, 4309, 6]);
  assert.equal(route.transactionReads.length, 0);
  route.release(readyValidation);
  const response = await pending;
  assert.equal(response.status, 200);
  assert.deepEqual(route.transactionReads, [{ where: { replyToMessageId: "human-1" }, select: { id: true } }]);
  assert.deepEqual(route.proposals, [{
    messageId: "reply-1",
    outcome: "Rename the button",
    ticketTitle: "Rename the button",
    targetProjectId: 15,
    targetProjectTitle: "Product",
    targetSectionId: 4309,
    targetSectionTitle: "Bugs",
  }]);
});

const projectRefusal = { project: null, error: { status: 403, message: "project refused" } };
const sectionRefusal = { section: null, error: { status: 404, message: "section refused" } };

for (const { name, validation, status, error } of [
  { name: "a role refusal wins over failed project and section reads", validation: { role: Response.json({ success: false, error: "insufficient_scope" }, { status: 403 }), project: new Error("project failed"), section: new Error("section failed") }, status: 403, error: "insufficient_scope" },
  { name: "a project refusal wins over a section refusal", validation: { project: projectRefusal, section: sectionRefusal }, status: 403, error: "project refused" },
  { name: "a project refusal wins over a failed section read", validation: { project: projectRefusal, section: new Error("section failed") }, status: 403, error: "project refused" },
  { name: "a section refusal is returned", validation: { section: sectionRefusal }, status: 404, error: "section refused" },
]) {
  test(`chat proposal: ${name}`, async () => {
    const route = proposalRoute();
    const pending = route.send();
    await settle();
    route.release({ ...readyValidation, ...validation });
    const response = await pending;
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { success: false, error });
    assert.equal(route.transactionReads.length, 0);
    assert.equal(route.proposals.length, 0);
  });
}
