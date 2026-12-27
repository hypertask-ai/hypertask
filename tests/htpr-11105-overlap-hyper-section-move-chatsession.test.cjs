const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const requester = { id: 985, email: "qa@example.test", displayName: "QA" };
const bot = { id: 332, email: "bot@example.test", displayName: "HyperAI" };

function timeline() {
  const events = [];
  const track = (name, result) => async (...args) => {
    events.push(`${name}:start`);
    await new Promise((resolve) => setImmediate(resolve));
    events.push(`${name}:end`);
    return typeof result === "function" ? result(...args) : result;
  };
  return { events, track };
}

function assertOverlap(events, first, second) {
  for (const name of [first, second]) assert.ok(events.includes(`${name}:start`), `${name} must run`);
  assert.ok(events.indexOf(`${first}:start`) < events.indexOf(`${second}:end`), events.join(", "));
  assert.ok(events.indexOf(`${second}:start`) < events.indexOf(`${first}:end`), events.join(", "));
}

async function quietErrors(run) {
  const original = console.error;
  console.error = () => {};
  try {
    return await run();
  } finally {
    console.error = original;
  }
}

test("create-session returns empty messages without reading them", async () => {
  const creates = [];
  const { POST } = loadModule("src/app/api/ai-chat/create-session/route.ts", {
    "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run() },
    "@/lib/api/rateLimit": { checkRestRateLimit: async () => null },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 985 }) },
    "@/lib/agents/chatService": {},
    "@/utils/controllers/tasks/assertTaskAccess": { taskAccessWhere: () => ({}) },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/lib/prisma": {
      default: {
        chatSession: {
          create: async (args) => {
            creates.push(args);
            return { id: "session-1", userId: 985, title: "New AI Chat" };
          },
        },
      },
    },
  });

  const response = await POST(
    new NextRequest("https://app.hypertask.ai/api/ai-chat/create-session", { method: "POST", body: "{}" }),
  );

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    success: true,
    session: { id: "session-1", userId: 985, title: "New AI Chat", messages: [] },
  });
  assert.equal(creates.length, 1);
  assert.equal("include" in creates[0], false);
});

function sectionHarness({ existing, allowed }) {
  const { events, track } = timeline();
  const checkedProjects = [];
  const { updateSection } = loadModule("src/utils/controllers/section/sectionService.ts", {
    "@/lib/prisma": {
      default: {
        section: { findUnique: track("section", existing) },
        project: {
          findFirst: track("access", ({ where }) => {
            checkedProjects.push(where.id);
            return allowed ? { id: where.id } : null;
          }),
        },
      },
    },
    "@/lib/api/contracts/sectionWrites": { wipLimitSchema: { optional: () => ({ safeParse: () => ({ success: true }) }) } },
    "@/utils/controllers/notifications/agentFirstTaskEmail": {},
    "@/lib/telemetry/activationOccurrences": {},
    "@/lib/telemetry/savedWork": {},
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}), savedViewBoardAccessWhere: () => ({}) },
    "@/utils/generateRank": { default: () => "A0500" },
    "./viewHelpers": {},
  });
  return { events, checkedProjects, updateSection };
}

const column = { id: 7, projectId: 15, section_title: "Todo", wipLimit: null };

for (const [name, existing, projectId, status] of [
  ["a missing column is 400", null, 15, 400],
  ["a column on another board is 404", column, 16, 404],
  ["a refused board is 403", column, 15, 403],
]) {
  test(`updateSection overlaps its reads and ${name} when access is denied`, async () => {
    const h = sectionHarness({ existing, allowed: false });
    const result = await h.updateSection({ sectionId: 7, projectId, userId: 985 });
    assert.equal(result.status, status);
    assert.deepEqual(h.checkedProjects, [projectId]);
    assertOverlap(h.events, "section", "access");
  });
}

test("updateSection without a board checks the column's own board", async () => {
  const h = sectionHarness({ existing: column, allowed: false });
  const result = await h.updateSection({ sectionId: 7, userId: 985 });
  assert.equal(result.status, 403);
  assert.deepEqual(h.checkedProjects, [15]);
  assert.deepEqual(h.events, ["section:start", "section:end", "access:start", "access:end"]);
});

function hyperHarness({ bearer = false, users = [requester, bot] } = {}) {
  const { events, track } = timeline();
  const userReads = [];
  const generated = [];
  const posted = [];
  const toolUsers = [];
  const { POST } = loadModule("src/app/api/ai/hyper-mentioned/route.ts", {
    "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run() },
    "@/lib/net/downloadWithoutBrotli": {},
    "@/app/api/ai/_lib/planGate": { haiku55ModelEnabled: async () => false },
    "@/lib/errors/reportError": { reportError: async () => undefined },
    "@/app/api/ai/_lib/modelProvider": { configureAiModelUsage: () => undefined },
    "@/lib/ai/prompts/registry": { renderPrompt: () => "Mention rules" },
    ai: {
      generateText: async (args) => {
        generated.push(args);
        return { text: "<p>Reply</p>", steps: [] };
      },
      stepCountIs: () => () => false,
    },
    "@/lib/prisma": {
      default: {
        user: {
          findUnique: ({ where }) => {
            userReads.push(where.id);
            return track(`user-${where.id}`, users.find(({ id }) => id === where.id) ?? null)();
          },
        },
        task: { findFirst: async () => ({ id: 42, userId: 985 }) },
        project: { findMany: async () => [{ id: 15 }] },
      },
    },
    "@/lib/ai/hyperAiConfirmation": {},
    "@/app/api/ai/_lib/editorAi": {
      getCurrentUserFromCookies: async () => (bearer ? null : requester),
      selectTaskWriterModel: async () => ({ model: "test", modelId: "test" }),
      retrieveTaskWriterContext: track("related", ""),
      createTaskWriterUserContent: (text) => text,
      errorMessage: (error) => error.message,
    },
    "@/utils/controllers/comments/createCommentService": { createCommentService: async (args) => posted.push(args) },
    "@/utils/controllers/comments/linkifyTicketRefs": { linkifyTicketRefs: async (text) => text },
    "@/utils/controllers/comments/ticketRefLinker": { markAiDetailAnchors: (text) => text },
    "@/app/api/ai/_lib/currentTaskContext": {
      htmlToText: (text) => text,
      resolveAiUsageTaskId: async () => 42,
      loadCurrentTaskContext: track("context", ""),
      loadCurrentTaskImages: async () => [],
    },
    "@/utils/helperFunctions/sanitizeRichHtml": { sanitizeRichHtml: (text) => text },
    "@/app/api/ai/_lib/skills": { resolveSkills: async (text) => ({ cleanedText: text }) },
    "@/lib/aiModelOptions": { resolveAiModelMention: () => null, aiModelOptions: [] },
    "@/app/api/ai/_lib/providerGate": { getProjectTeamProviderContext: async () => ({ projectId: 15, settings: {} }) },
    "@/lib/systemModelLadder": { isAiFeatureEnabled: () => true },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}), taskWriteAccessWhere: () => ({}) },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => (bearer ? null : { userId: 985 }) },
    "@/lib/auth/cookieIdentity": {
      verifyCookieIdentity: async () => (bearer ? { status: "missing" } : { status: "verified", id: 985 }),
    },
    "@/lib/auth/session": { SESSION_COOKIE: "session" },
    "@/lib/mcp/auth": { validateMcpAuth: async () => ({ user: requester, agentId: null }) },
    "@/app/api/ai/_lib/hyperAiTools": {
      createHyperAiTools: ({ user }) => {
        toolUsers.push(user);
        return {};
      },
      HYPER_AI_TOOL_COUNT: 0,
    },
    "@/app/api/ai/_lib/allowanceRefusal": { warnIfAllowanceRefused: () => null },
  });
  const send = () =>
    POST(
      new NextRequest("https://app.hypertask.ai/api/ai/hyper-mentioned", {
        method: "POST",
        headers: bearer ? { Authorization: "Bearer fixture" } : {},
        body: JSON.stringify({ projectId: 15, taskId: 42, text: "Summarize this" }),
      }),
    );
  return { events, userReads, generated, posted, toolUsers, send };
}

test.before(() => {
  process.env.NEXT_PUBLIC_HYPERAI_ID = "332";
});

test("hyper-mentioned reuses the session user and overlaps the bot read with context", async () => {
  const h = hyperHarness();
  const response = await h.send();
  assert.equal(response.status, 200);
  assert.deepEqual(h.userReads, [985, 332]);
  assert.deepEqual(h.toolUsers, [{ id: 985, email: requester.email }]);
  assert.equal(h.posted[0].currentUser.id, 332);
  assertOverlap(h.events, "context", "user-332");
});

test("hyper-mentioned overlaps the requester read for a bearer caller", async () => {
  const h = hyperHarness({ bearer: true });
  assert.equal((await h.send()).status, 200);
  assert.deepEqual(h.userReads, [985, 332]);
  assertOverlap(h.events, "context", "user-985");
  assertOverlap(h.events, "user-985", "user-332");
});

test("hyper-mentioned refuses a deleted bearer user before generating", async () => {
  const h = hyperHarness({ bearer: true, users: [bot] });
  assert.equal((await h.send()).status, 401);
  assert.equal(h.generated.length, 0);
});

test("hyper-mentioned reports a missing bot after generating", async () => {
  const h = hyperHarness({ users: [requester] });
  const response = await quietErrors(h.send);
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "HyperAI user not found" });
  assert.equal(h.generated.length, 1);
  assert.equal(h.posted.length, 0);
});
