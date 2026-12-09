const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const messyTitle =
  "Search still omits saved reminders for people after a rename and a reload in the growth board";

const messyDescription = `<p>Search still omits saved reminders. This deliberately long sentence contains far too many words for one short glance, and it says so plainly without any of the required headings.</p>
<p>See src/lib/search/reminders.ts and the read model snake_case_field for the join. Run <code>npm test -- reminders</code> to see it.</p>
<ul><li><p>The board 339 growth bot ticket has the same report.</p></li><li><p>Reloading the page does not fix it.</p></li></ul>`;

const aiTaskWriterHtml = `<h2>Summary</h2>
<p>Saved reminders created before the rename are skipped because the query filters on the old column while the writer saves the new one, so the list renders empty until the next full rebuild.</p>
<h2>Detail</h2>
<p>The reader in <code>src/lib/search/reminders.ts</code> still asks for <code>reminder_title_legacy</code>, and the writer writes <code>reminder_title</code>. Both run in the same request, so <code>rebuildSearch()</code> cannot reconcile them.</p>
<h2>Plan</h2>
<ul><li><p>Point the reader at the current column.</p></li><li><p>Drop the legacy fallback.</p></li></ul>`;

function mcpCreate() {
  const ctx = { user: { id: 6 }, agentId: "agent", teamScope: null };
  const calls = { writes: [] };
  const auth = { validateMcpAuth: async () => ctx, checkMcpRateLimit: async () => null };
  const create = load("src/lib/mcp/operations/tasks/create/operation.ts", {
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (fn) => fn,
      validateMcpRouteAuth: auth.validateMcpAuth,
      checkMcpRouteRateLimit: auth.checkMcpRateLimit,
      readMcpRouteJsonBody: async (request) => ({ ok: true, body: await request.json() }),
    },
    "@/lib/mcp/auth": auth,
    "@/lib/mcp/agents/scopes": { requireRole: async () => null },
    "@/lib/mcp/agents": { getMcpSessionAgentSummary: async () => null },
    "@/lib/mcp/tasks/services": {
      validateProjectAccess: async (projectId) => ({ project: { id: projectId, uniqueIdentifier: "QA", teamId: null } }),
      getSectionForTask: async () => ({ section: { id: 1, section_title: "Todo" } }),
      validateParentTask: async () => ({}),
      createTask: async (data) => { calls.writes.push(data); return { id: 42, ...data }; },
    },
    "@/utils/controllers/agents/boardMembers": { isAgentOnBoard: async () => true },
    "@/lib/mcp/tasks/mappers": { mapTaskToDetail: (task) => task },
    "@/lib/mcp/idempotency/idempotencyStore": {
      normalizeIdempotencyKey: () => null,
      withIdempotency: async (_op, _user, _key, _body, write) => write(),
      IdempotencyAccessError: class extends Error {},
      IdempotencyInProgressError: class extends Error {},
    },
    "@/lib/prisma": { default: { task: { findMany: async () => [] }, user: { findUnique: async () => null }, label: { findMany: async () => [] } } },
    "@/lib/flags": stubFlags({ "yper4-910-agent-writing": true, "htpr-8798-writing-house-rules": true, "htpr-7933-plain-language-ticket-template": true }),
    "@/lib/media/inlineAgentImages.server": { inlineAgentImagesForUser: async (text) => text },
    "@/utils/helperFunctions/sanitizeRichHtml": { sanitizeRichHtml: (text) => text },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false, planLimitResponse: () => null },
    "@/lib/mcp/operationContext": { getMcpOperationContext: async () => ({}) },
    "@/lib/mcp/tasks/validators": { validateCreateTaskBody: (body) => ({ valid: true, data: body }) },
    "@/lib/mcp/tasks/types": {},
    "@/lib/mcp/fieldError": { buildFieldError: (code, field, message) => ({ code, field, message }) },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (_request, error) => { throw error; } },
  }).POST;
  return {
    calls,
    post: (fields, projectId) =>
      create(new Request("https://app.hypertask.ai/api/mcp/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project_id: projectId, ...fields }),
      })),
  };
}

function appCreate() {
  const writes = [];
  const prisma = {
    user: { findUnique: async () => ({ id: 6, email: "qa@example.com", displayName: "QA", photoURL: null }) },
    project: { findFirst: async () => ({ id: 339 }), findUnique: async () => ({ uniqueIdentifier: "GROWTH" }) },
    task: { create: async ({ data }) => { writes.push(data); return { id: 91, projectId: 339, ...data }; } },
    section: { findFirst: async () => ({ id: 12, section_title: "Todo" }) },
    label: { findMany: async () => [] },
    $executeRaw: async () => {},
  };
  const effects = {
    schedulePostCreateWork() {},
    persistAssignee: async () => ({}),
    createAssigneeActivityAndNotification: async () => {},
    createPriorityActivity: async () => {},
    createEstimateAndActivity: async () => {},
    getActiveAgentOwnerId: async () => 6,
    isAgentAssignee: () => false,
  };
  const api = load("src/lib/api/task-writes/create-global.ts", {
    "@/lib/flags": stubFlags({
      "htpr-7054-ctrlj-due-date": true,
      "htpr-7471-writer-board-format": true,
      "htpr-7513-writer-project-labels": true,
      "htpr-9010-task-writer-brain-tag": true,
    }),
    "@/lib/media/inlineAgentImages.server": { inlineAgentImagesForUser: async (text) => text },
    "@/lib/api/task-writes/create-global-effects": effects,
    "./create-global-effects": effects,
    "@/utils/controllers/agents/boardMembers": { isAgentOnBoard: async () => true },
    "@prisma/client": { Prisma: { PrismaClientKnownRequestError: Error } },
    "@/utils/generateRank": { default: () => "a" },
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@/utils/controllers/tasks/getNextUniqueTaskIndex": { getNextUniqueTaskIndex: async () => 4 },
    "@/lib/mcp/webhooks/taskEvents": { createTaskWithBoardWebhookOutbox: async (_prisma, _actor, callback) => ({ ...(await callback(prisma)), boardWebhookDeliveryIds: [] }) },
    "@/lib/mcp/webhooks/outbox": { publishBoardWebhookDeliveries: async () => {} },
    "@/lib/agentWebhooks/outbox": { persistAgentTaskCreatedPending: async () => {} },
    "@/lib/telemetry/savedWork": { CREATION_AGENT_HEADER: "X-Hypertask-Creation-Agent", CREATION_CHANNEL_HEADER: "X-Hypertask-Creation-Channel", creationChannelFromHeader: () => "web" },
    "@/lib/auth/agentScope": { agentScopeEnforced: () => true, recordAgentBoardScopeMiss: () => {}, prepareAgentScope: async () => {}, withAgentScopeRequest: (_request, run) => run() },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => null },
    "@/lib/auth/resolveActingAgent": { resolveActingAgent: ({ sessionAgentId }) => ({ ok: true, agentId: sessionAgentId ?? null }) },
    "@/lib/auth/session": { SESSION_COOKIE: "session", verifySession: (token) => token === "signed" ? { id: 6, agentId: "agent" } : null },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "better-auth/cookies": { parseCookies: () => new Map() },
  });
  return {
    writes,
    post: (fields) =>
      api.POST({ json: async () => ({ ...fields, projectId: 339, userId: 6, sectionId: 12, agentId: "agent" }), headers: new Headers(), cookies: { session: "signed" } }, { userId: 6, agentId: "agent" }),
  };
}

function taskRoutes() {
  const ctx = { user: { id: 6 }, agentId: "agent", teamScope: null };
  const calls = { writes: 0 };
  const auth = { validateMcpAuth: async () => ctx, checkMcpRateLimit: async () => null };
  const stubs = {
    "next/server": { NextResponse: Response },
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (fn) => fn, validateMcpRouteAuth: auth.validateMcpAuth, checkMcpRateLimit: auth.checkMcpRateLimit, readMcpRouteJsonBody: async (request) => ({ ok: true, body: await request.json() }) },
    "@/lib/mcp/auth": auth,
    "@/lib/mcp/agents/scopes": { requireRole: async () => null },
    "@/lib/mcp/agents": { getMcpSessionAgentSummary: async () => null },
    "@/lib/mcp/tasks/services": {
      validateProjectAccess: async () => ({ project: { uniqueIdentifier: "QA", teamId: null } }),
      getSectionForTask: async () => ({ section: { id: 1, section_title: "Todo" } }),
      validateParentTask: async () => ({}),
      createTask: async (data) => { calls.writes++; return { id: 42, ...data }; },
    },
    "@/utils/controllers/agents/boardMembers": { isAgentOnBoard: async () => true },
    "@/lib/mcp/tasks/mappers": { mapTaskToDetail: (task) => task },
    "@/lib/mcp/idempotency/idempotencyStore": { normalizeIdempotencyKey: () => null, withIdempotency: async (_op, _user, _key, _body, write) => write(), IdempotencyAccessError: class extends Error {}, IdempotencyInProgressError: class extends Error {} },
    "@/lib/prisma": { default: { task: { findMany: async () => [{ id: 42, title: "Original", description: "" }] }, user: { findUnique: async () => ({ id: 6, email: "qa@example.com" }) } } },
    "@/lib/flags": { isFeatureEnabled: async (key) => key === "yper4-910-agent-writing" },
    "@/lib/media/inlineAgentImages.server": { inlineAgentImagesForUser: async (text) => text },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (request, error) => { throw error; } },
    "@/lib/mcp/tasks/agentMutationLeaseAdoption": { withAdoptedAgentMutationLease: async (_db, _actor, execute) => execute() },
    "@/lib/pullRequests/taskPullRequests": {},
    "./fields/findTasks": { findTasksByIdentifier: async () => [{ id: 42, status: "Normal" }] },
    "./fields/persist": { persistTaskUpdates: async () => { calls.writes++; return { success: true, tasks: [{ id: 42 }] }; } },
    "@/lib/auth/session": { SESSION_COOKIE: "session", signSession: () => "test-session" },
    "@/lib/auth/slimUserCookie": { slimUserForCookie: (user) => user },
  };
  const update = load("src/lib/mcp/operations/tasks/update/operation.ts", stubs).POST;
  return {
    calls,
    update: (body) => update(new Request("https://app.hypertask.ai/api/mcp/tasks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ task_id: 42, ...body }) })),
  };
}

function draftPublish() {
  const ctx = { user: { id: 6 }, agentId: "agent", teamScope: null };
  const draft = {
    id: 1,
    userId: 6,
    taskId: 42,
    type: "Description",
    content: `${aiTaskWriterHtml}<p>Saved reminders render again after the rename, including the growth board 339 report.</p>`,
    task: { id: 42, projectId: 339, ticketNumber: "GROWTH-9", project: { ownerId: 6, members: [] } },
  };
  const calls = { fetched: [] };
  global.fetch = async (url, init) => {
    calls.fetched.push({ url, body: init.body });
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const publish = load("src/lib/mcp/operations/drafts/[draft_id]/publish/operation.ts", {
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (fn) => fn, validateMcpRouteAuth: async () => ctx, checkMcpRouteRateLimit: async () => null },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/auth/agentScope": { agentScopeEnforced: () => true, recordAgentBoardScopeMiss: () => {} },
    "@/utils/controllers/tasks/assertTaskAccess": { userCanAccessTask: async () => true },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (_request, error) => { throw error; } },
    "@/lib/prisma": {
      default: {
        drafts: { findUnique: async () => draft },
        user: { findUnique: async () => ({ id: 6, email: "qa@example.com", displayName: "QA", photoURL: null }) },
      },
    },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/utils/controllers/comments/createCommentService": { createCommentService: async () => ({ id: 9 }) },
    "@/utils/controllers/urls/extractUrlsFromContent": { persistUrlsForComment: async () => {}, persistUrlsForDescription: async () => {} },
    "@/lib/auth/session": { signSession: () => "test-session", SESSION_COOKIE: "session" },
    "@/lib/auth/slimUserCookie": { slimUserForCookie: (user) => user },
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) }, NextRequest: Request },
  }).POST;
  return {
    calls,
    publish: () => publish(new Request("https://app.hypertask.ai/api/mcp/drafts/1/publish", { method: "POST", body: "{}" }), { params: Promise.resolve({ draft_id: "1" }) }),
  };
}

test("an agent creates a messy ticket on client board 339 and internal board 15", async () => {
  const tool = mcpCreate();
  for (const projectId of [339, 15]) {
    const response = await tool.post({ title: messyTitle, description: messyDescription }, projectId);
    const body = await response.json();
    assert.equal(response.status, 200, `${projectId}: ${JSON.stringify(body)}`);
    assert.equal(body.success, true);
  }
  assert.equal(tool.calls.writes.length, 2);
  assert.equal(tool.calls.writes[0].title, messyTitle);
  assert.match(tool.calls.writes[1].description, /snake_case_field/);
});

test("an agent creates a messy ticket through the shared app write route", async () => {
  const app = appCreate();
  const response = await app.post({ title: messyTitle, description: messyDescription });
  assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
  assert.equal(app.writes.length, 1);
  assert.equal(app.writes[0].title, messyTitle);
});

test("Hypertask AI Task Writer HTML is accepted on create without a plain-language block", async () => {
  const tool = mcpCreate();
  const response = await tool.post({ title: "Saved reminders render after the rename", description: aiTaskWriterHtml }, 15);
  assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
  assert.equal(tool.calls.writes.length, 1);
  assert.match(tool.calls.writes[0].description, /src\/lib\/search\/reminders\.ts/);
});

test("an agent updates a task title and description with natural technical text", async () => {
  const { calls, update } = taskRoutes();
  for (const dry_run of [false, true]) {
    const response = await update({ title: messyTitle, description: messyDescription, dry_run });
    assert.equal(response.status, 200, `${dry_run}: ${JSON.stringify(await response.clone().json())}`);
  }
  assert.equal(calls.writes, 1);
});

test("an agent publishes a task description draft with AI Task Writer HTML", async () => {
  const { calls, publish } = draftPublish();
  const response = await publish();
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.success, true);
  assert.equal(calls.fetched.length, 1);
  assert.match(calls.fetched[0].body, /src\/lib\/search\/reminders\.ts/);
});
