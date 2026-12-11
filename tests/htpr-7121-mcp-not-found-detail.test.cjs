const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

function loadPost({ flagOn, knownLabelIds }) {
  let created = 0;
  let createdLabels;
  const json = (body, init) => ({ body, status: init && init.status });
  const stubs = {
    "@/lib/planLimits": {
      isPlanLimitReachedError: () => false, isPlanLimitsEnabled: async () => false, assertTaskCountTransition: async () => {},
      assertTicketRoom: async () => {}, assertProjectTicketRoom: async () => {}, assertBoardRoom: async () => {},
    },
    "@/lib/agents/writing": require("./task-route-loader.cjs").load("src/lib/agents/writing.ts", {}),
    "@/lib/agents/writingEnforcement": require("./helpers/stub-map.cjs").enforcementFor(require("./task-route-loader.cjs").load("src/lib/agents/writing.ts", {})),
    "@/lib/media/inlineAgentImages.server": { inlineAgentImagesForUser: async (html) => html },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (fn) => fn,
      validateMcpRouteAuth: async () => ({ user: { id: 1 } }),
      checkMcpRouteRateLimit: async () => null,
      readMcpRouteJsonBody: async (req) => ({ ok: true, body: req.body }),
    },
    "@/lib/mcp/tasks/validators": {
      validateCreateTaskBody: (body) => ({
        valid: true,
        data: { project_id: 7, title: "t", section_id: 5, labels: body.labels },
      }),
    },
    "@/lib/mcp/tasks/services": {
      validateProjectAccess: async () => ({ project: { uniqueIdentifier: "X", teamId: 1 } }),
      getSectionForTask: async () => ({ section: { id: 5, section_title: "To do" } }),
      validateParentTask: async () => ({}),
      validateProjectMemberIds: async () => ({}),
      createTask: async (data) => { created += 1; createdLabels = data.labels; return { id: 1 }; },
      matchLabelIds: (projectLabels, labels) => {
        const find = (entry) => projectLabels.find(
          (label) => label.id === entry || label.value?.trim().toLowerCase() === entry.trim().toLowerCase(),
        );
        const entries = labels.map(String);
        return {
          ids: entries.map(find).filter(Boolean).map((label) => label.id),
          unresolved: entries.filter((entry) => !find(entry)),
        };
      },
    },
    "@/lib/mcp/tasks/mappers": { mapTaskToDetail: (t) => t },
    "@/utils/helperFunctions/sanitizeRichHtml": { sanitizeRichHtml: (s) => s },
    "@/lib/mcp/idempotency/idempotencyStore": {
      IdempotencyAccessError: class extends Error {},
      IdempotencyInProgressError: class extends Error {},
      normalizeIdempotencyKey: () => null,
      withIdempotency: async (_a, _b, _c, _d, fn) => fn(),
    },
    "@/lib/mcp/fieldError": {
      buildFieldError: (code, field, message) => ({ success: false, error: message, code, field }),
    },
    "@/lib/mcp/agents/scopes": { requireRole: async () => null },
    "@/utils/controllers/agents/boardMembers": { isAgentOnBoard: async () => true },
    "@/lib/mcp/agents": { getMcpSessionAgentSummary: async () => null },
    "@/lib/mcp/operationContext": { getMcpOperationContext: () => undefined },
    "@/lib/flags": { isFeatureEnabled: async () => flagOn },
    "@/lib/prisma": {
      __esModule: true,
      default: {
        label: {
          findMany: async () => knownLabelIds.map((id) => ({ id, value: `Name ${id}` })),
        },
      },
    },
    "next/server": { NextResponse: { json } },
  };
  const { POST } = loadModule("src/lib/mcp/operations/tasks/create/operation.ts", stubs);
  return { POST, created: () => created, createdLabels: () => createdLabels };
}

const request = (labels) => ({ body: { labels }, headers: { get: () => null } });

test("unknown label ids return a 404 that names them", async () => {
  const { POST, created } = loadPost({ flagOn: true, knownLabelIds: ["a"] });
  const res = await POST(request(["a", "zzz", "yyy"]));
  assert.equal(res.status, 404);
  assert.equal(res.body.field, "labels");
  assert.match(res.body.message, /Label\(s\) not found on board 7: zzz, yyy/);
  assert.doesNotMatch(res.body.message, /\ba,/);
  assert.equal(created(), 0);
});

test("known labels still create the ticket", async () => {
  const { POST, created } = loadPost({ flagOn: true, knownLabelIds: ["a", "b"] });
  const res = await POST(request(["a", "b"]));
  assert.equal(res.status, 200);
  assert.equal(created(), 1);
});

test("label names resolve to ids before the ticket is created", async () => {
  const { POST, created, createdLabels } = loadPost({ flagOn: true, knownLabelIds: ["a", "b"] });
  const res = await POST(request(["name a", "b"]));
  assert.equal(res.status, 200);
  assert.equal(created(), 1);
  assert.deepEqual(createdLabels(), ["a", "b"]);
});

