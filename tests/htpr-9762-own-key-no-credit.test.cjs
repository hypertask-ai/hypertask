const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const { createAiFundingStub } = require("./helpers/ai-funding-stub.cjs");

const flagKey = "htpr-9762-own-key-no-credit";
const noCreditMessage = "Your DeepSeek key has no credit left. Top it up, or change it in Settings, AI, Bring your own key.";

function deepSeekNoBalance() {
  return Object.assign(new Error("Insufficient Balance"), {
    name: "AI_APICallError", statusCode: 402,
    url: "https://api.deepseek.com/chat/completions",
  });
}

function mcpHarness({ provider = "byok:deepseek", failure = deepSeekNoBalance(), enabled = true, flagError = false } = {}) {
  const reports = [], serverFaults = [], checks = [];
  class ProjectAccessError extends Error {}
  class AiFeatureDisabledError extends Error {}
  const editorAi = {
    errorMessage: (error) => error.message,
    filterOneImagePass: (text) => ({ emit: text, leftover: "" }),
  };
  const stubs = {
    "@/app/api/ai/_lib/aiFunding": createAiFundingStub(),
    "@/lib/ai/tools/constants": {},
    "@/lib/errors/reportError": { reportError: async (report) => reports.push(report) },
    "@/lib/flags": { isFeatureEnabled: async (key, userId) => {
      checks.push([key, userId]);
      if (flagError) throw new Error("Flag store unavailable");
      return enabled;
    } },
  };
  const draft = loadModule("src/app/api/ai/_lib/taskWriterDraft.ts", {
    ...stubs,
    "@/lib/net/downloadWithoutBrotli": { downloadWithoutBrotli: async () => null },
    ai: { generateText: async () => { throw failure; } },
    "./modelProvider": { configureAiModelUsage() {} },
    "./editorAi": editorAi,
    "./taskWriterRun": {
      prepareTaskWriterRun: async () => ({
        selected: { model: {}, settings: {}, usageProvider: provider, teamId: "team-fixture", modelId: "deepseek-flash" },
        instructions: "", messages: [], skills: [], validateDraft: true,
      }),
    },
    "./taskWriterProperties": {},
    "@/lib/ai/taskWriterDuplicateGuard": {},
  });
  const route = loadModule("src/app/api/mcp/ai/task-writer/route.ts", {
    ...stubs,
    "@/app/api/ai/_lib/skillAccess": { AccountSkillAccessError: class extends Error {} },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      reportServerFault: (_request, error) => serverFaults.push(error),
      validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId: "agent-fixture", teamScope: null }),
      checkMcpRouteRateLimit: async () => null,
    },
    "next/server": { NextResponse: { json: Response.json } },
    "@/lib/mcp/auth": { createUnauthorizedResponse: () => Response.json({}, { status: 401 }) },
    "@/app/api/ai/_lib/editorAi": editorAi,
    "@/app/api/ai/_lib/taskWriterRun": {
      AiFeatureDisabledError, ProjectAccessError,
      taskWriterRequestSchema: { parse: (body) => body },
    },
    "@/app/api/ai/_lib/taskWriterDraft": draft,
    "@/app/api/ai/_lib/aiErrorReport": { reportAiRequestError: async (report) => reports.push(report) },
  });
  return {
    reports, serverFaults, checks,
    post: async () => {
      const response = await route.POST({ json: async () => ({ project_id: 15, prompt: "Draft a task" }) });
      return { status: response.status, body: await response.json() };
    },
  };
}

test("MCP task writer answers 402 with a top-up message when the team's own key has no credit", async () => {
  const h = mcpHarness();
  const { status, body } = await h.post();
  assert.equal(status, 402);
  assert.deepEqual(body, { success: false, error: noCreditMessage });
  assert.equal(h.reports.length, 0);
  assert.equal(h.serverFaults.length, 0);
  assert.deepEqual(h.checks, [[flagKey, 6]]);
});

test("retry wrappers around an own-key 402 still get the top-up answer", async () => {
  const h = mcpHarness({ failure: Object.assign(new Error("Failed after 3 attempts"), { lastError: deepSeekNoBalance() }) });
  const { status, body } = await h.post();
  assert.equal(status, 402);
  assert.equal(body.error, noCreditMessage);
  assert.equal(h.reports.length, 0);
  assert.equal(h.serverFaults.length, 0);
});

test("flag off or unreadable keeps the production 502 and the error report", async () => {
  for (const options of [{ enabled: false }, { flagError: true }]) {
    const h = mcpHarness(options);
    const { status, body } = await h.post();
    assert.equal(status, 502);
    assert.deepEqual(body, { success: false, error: "Insufficient Balance" });
    assert.equal(h.reports.length, 1);
    assert.equal(h.serverFaults.length, 0);
  }
});

test("Hypertask-funded credit and other own-key provider failures still answer 502 and report", async () => {
  for (const options of [
    { provider: "gateway" },
    { provider: "platform:anthropic" },
    { failure: Object.assign(new Error("Upstream exploded"), { statusCode: 500 }) },
  ]) {
    const h = mcpHarness(options);
    const { status, body } = await h.post();
    assert.equal(status, 502);
    assert.equal(body.error, options.failure?.message ?? "Insufficient Balance");
    assert.equal(h.reports.length, 1);
    assert.equal(h.serverFaults.length, 0);
  }
});

test("an unclassified own-key failure still answers 500 and reports its server fault", async () => {
  const failure = new TypeError("draft.html is undefined");
  const h = mcpHarness({ failure });
  const { status, body } = await h.post();
  assert.equal(status, 500);
  assert.deepEqual(body, { success: false, error: failure.message });
  assert.equal(h.reports.length, 1);
  assert.deepEqual(h.serverFaults, [failure]);
});

function tracingHarness({ enabled = true, flagError = false } = {}) {
  const pending = [], rows = [], reports = [], checks = [];
  const stubs = {
    "./tokenPassFallback": { createTokenPassFallbackMiddleware: () => ({ specificationVersion: "v4" }) },
    "@/lib/net/fetchWithoutBrotli": {},
    "@vercel/functions": { waitUntil: (promise) => pending.push(promise) },
    "./aiUsage": { logAiUsage: async (row) => rows.push(row) },
    "@/lib/ai/prompts/registry": { identifyPrompt: () => ({}) },
    "@/lib/telemetry/aiChatObservability": { recordAiChatTurn: async () => {} },
    "@/lib/errors/reportError": { reportError: async (report) => reports.push(report) },
    "@/lib/ai/tools/constants": {},
    "@/lib/flags": { isFeatureEnabled: async (key, userId) => {
      checks.push([key, userId]);
      if (flagError) throw new Error("Flag store unavailable");
      return enabled;
    } },
    "@ai-sdk/anthropic": {}, "@ai-sdk/openai": {}, "@openrouter/ai-sdk-provider": {}, ai: {},
    "@/app/api/ai/_lib/sharedAllowance": { sharedAiAllowanceErrorMessage: () => null },
    "@/lib/aiModelOptions": {}, "@/lib/aiProviders": {},
    "@/lib/aiAllowancePolicy": {}, "@/lib/aiUsageClassification": {}, "@/lib/ai/customEndpoint": {},
  };
  stubs["@/app/api/ai/_lib/aiFunding"] = createAiFundingStub(stubs);
  const api = loadModule("src/app/api/ai/_lib/modelProvider.ts", stubs);
  return { api, rows, reports, checks, flush: async () => Promise.all(pending) };
}

async function failGeneration(h, context) {
  const middleware = h.api.createUsageTracingMiddleware({ userId: 6, feature: "task-writer", ...context }, "deepseek-flash");
  const failure = deepSeekNoBalance();
  await assert.rejects(
    middleware.wrapGenerate({ params: { prompt: [] }, doGenerate: async () => { throw failure; } }),
    (error) => error === failure,
  );
  await h.flush();
}

test("generation tracing records an own-key no-credit failure without an error alert", async () => {
  const h = tracingHarness();
  await failGeneration(h, { provider: "byok:deepseek" });
  assert.equal(h.rows.length, 1);
  assert.equal(h.rows[0].outcome, "failed");
  assert.equal(h.reports.filter((report) => report.message === "AI model generation failed").length, 0);
  assert.deepEqual(h.checks, [[flagKey, 6]]);
});

test("generation tracing still alerts for flag off, unreadable flags and Hypertask-funded credit", async () => {
  for (const [options, provider] of [[{ enabled: false }, "byok:deepseek"], [{ flagError: true }, "byok:deepseek"], [{}, "gateway"]]) {
    const h = tracingHarness(options);
    await failGeneration(h, { provider });
    const alerts = h.reports.filter((report) => report.message === "AI model generation failed");
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].extra.errorClass, "credit_exhausted");
  }
});

test("the flag is a small Everyone bugfix", () => {
  const flag = require("./helpers/flag-files.cjs").definitions().find((definition) => definition.key === flagKey);
  assert.ok(flag);
  assert.equal(flag.kind, "bugfix");
  assert.equal(flag.defaultMode, "EVERYONE");
  assert.equal(flag.releaseRisk.risk, "small");
  assert.equal(flag.releaseRisk.highRisk, undefined);
});
