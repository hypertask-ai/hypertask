const test = require("node:test");
const assert = require("node:assert/strict");
const { assertProblemBody } = require("./helpers/problem-document.cjs");
const { load } = require("./task-route-loader.cjs");
const { loadRouteWrapper } = require("./helpers/mcp-route-wrapper.cjs");
const { createAiFundingStub } = require("./helpers/ai-funding-stub.cjs");

function creditExhausted() {
  return Object.assign(new Error("Insufficient credits on the AI Gateway"), { statusCode: 402 });
}

function harness(draftOutcome) {
  const crashReports = [];
  const aiReports = [];
  const pending = [];
  const crashReport = load("src/lib/mcp/operationCrashReport.ts", {
    "@vercel/functions": { waitUntil: promise => pending.push(promise) },
    "@/lib/errors/reportError": { reportError: async report => { crashReports.push(report); } },
  });
  const wrapper = loadRouteWrapper({
    "./operationCrashReport": crashReport,
    "@/lib/aiFeedback/automatic": { queueRestFailure: () => {} },
    "@/lib/mcp/auth": {},
    "@/lib/mcp/readJsonBody": {},
    "@/lib/mcp/tasks/agentMutationLeaseAdoption": {},
    "./dbTiming": { createMcpDbTiming: () => ({}), mcpDbTimings: { run: (_, run) => run() }, mcpDbTimingHeader: () => "" },
  });
  wrapper.validateMcpRouteAuth = async () => ({ user: { id: 985 }, agentId: null });
  wrapper.checkMcpRouteRateLimit = async () => null;
  const aiErrorReport = load("src/app/api/ai/_lib/aiErrorReport.ts", {
    "@/app/api/ai/_lib/aiFunding": createAiFundingStub(),
    "@/lib/errors/reportError": { reportError: async report => { aiReports.push(report); } },
  });
  const { POST } = load("src/app/api/mcp/ai/task-writer/route.ts", {
    "@/lib/ai/ownKeyNoCredit": { OWN_KEY_NO_CREDIT_ERROR_NAME: "OwnKeyNoCreditError" },
    "@/app/api/ai/_lib/skillAccess": { AccountSkillAccessError: class extends Error {} },
    "@/lib/mcp/routeWrapper": wrapper,
    "@/app/api/ai/_lib/aiFunding": createAiFundingStub(),
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "@/lib/mcp/auth": { createUnauthorizedResponse: () => Response.json({}, { status: 401 }) },
    "@/app/api/ai/_lib/editorAi": { errorMessage: error => (error instanceof Error ? error.message : String(error)) },
    "@/app/api/ai/_lib/taskWriterRun": {
      AiFeatureDisabledError: class extends Error {},
      ProjectAccessError: class extends Error {},
      taskWriterRequestSchema: { parse: value => value },
    },
    "@/app/api/ai/_lib/taskWriterDraft": { generateTaskWriterDraft: draftOutcome },
    "@/app/api/ai/_lib/aiErrorReport": aiErrorReport,
  });
  const url = "https://app.hypertask.ai/api/mcp/ai/task-writer";
  const request = {
    url,
    method: "POST",
    headers: new Headers(),
    nextUrl: new URL(url),
    json: async () => ({ project_id: 9763, prompt: "Draft a task" }),
  };
  return {
    crashReports,
    aiReports,
    post: async () => {
      const response = await POST(request);
      await Promise.all(pending);
      return { status: response.status, body: await response.json() };
    },
  };
}

test("a provider credit failure answers 502 and files only the classified AI report, never a causeless MCP crash", async () => {
  const h = harness(async () => { throw creditExhausted(); });

  const { status, body } = await h.post();

  assert.equal(status, 502);
  assertProblemBody(body, { success: false, error: "AI service is temporarily unavailable" }, "bad_gateway");
  assert.deepEqual(h.crashReports, []);
  assert.equal(h.aiReports.length, 1);
  assert.equal(h.aiReports[0].extra.errorClass, "credit_exhausted");
});

test("an unclassified failure stays 500, hides the real error from the caller and names it in the MCP crash report", async () => {
  const h = harness(async () => { throw new TypeError("draft.html is undefined"); });

  const { status, body } = await h.post();

  assert.equal(status, 500);
  assertProblemBody(body, { success: false, error: "Failed to generate ticket text" }, "internal_error");
  assert.equal(h.aiReports.length, 1);
  assert.equal(h.aiReports[0].extra.errorClass, "provider_error");
  assert.equal(h.crashReports.length, 1);
  assert.equal(h.crashReports[0].extra.errorName, "TypeError");
  assert.equal(h.crashReports[0].message, "MCP POST /api/mcp/ai/task-writer failed with TypeError");
  assert.match(h.crashReports[0].stack, /\n\s+at /);
});

test("an empty draft keeps its 500 and JSON contract and reports its cause once", async () => {
  const h = harness(async () => ({ success: false, error: "Could not write this task, try again" }));

  const { status, body } = await h.post();

  assert.equal(status, 500);
  assertProblemBody(body, { success: false, error: "Could not write this task, try again" }, "internal_error");
  assert.equal(h.crashReports.length, 1);
  assert.equal(h.crashReports[0].extra.errorName, "Error");
  assert.match(h.crashReports[0].stack, /\n\s+at /);
  assert.deepEqual(h.aiReports, []);
});
