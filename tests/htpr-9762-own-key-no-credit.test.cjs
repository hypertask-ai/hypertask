const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const { createJiti } = require("jiti");
const { createAiFundingStub } = require("./helpers/ai-funding-stub.cjs");

const root = path.resolve(__dirname, "..");
const jiti = createJiti(__filename, { fsCache: false });
const flagKey = "htpr-9762-own-key-no-credit";
const noCreditMessage = "Your DeepSeek key has no credit left. Top it up, or change it in Settings, AI, Bring your own key.";
const quiet = { log() {}, info() {}, warn() {}, error() {} };

function load(file, stubs, globals = {}) {
  const filename = path.join(root, file);
  const code = jiti.transform({ source: fs.readFileSync(filename, "utf8"), filename, ts: true });
  const loaded = { exports: {} };
  const resolve = (id) => {
    if (Object.hasOwn(stubs, id)) return stubs[id];
    throw new Error(`Unexpected import: ${id}`);
  };
  vm.runInNewContext(code, {
    module: loaded, exports: loaded.exports, require: resolve, jitiImport: async (id) => resolve(id),
    Error, Set, Promise, console: quiet, ...globals,
  }, { filename });
  return loaded.exports;
}

function deepSeekNoBalance() {
  return Object.assign(new Error("Insufficient Balance"), {
    name: "AI_APICallError", statusCode: 402,
    url: "https://api.deepseek.com/chat/completions",
  });
}

function ownKeyModule({ enabled = true, flagError = false, checks = [] } = {}) {
  const errors = load("src/lib/ai/chatStream/errors.ts", {
    "@/app/api/ai/_lib/aiFunding": createAiFundingStub(),
    "@/lib/api/errorMessage": { toErrorMessage: (error) => error.message },
    zod: { z: {} },
    "@/lib/errors/reportError": { reportError: async () => {} },
    "@/lib/ai/tools/constants": {},
    "@/lib/flags/definitions/htpr-7754-deepseek-auth-refusal": load("src/lib/flags/definitions/htpr-7754-deepseek-auth-refusal.ts", {}),
  });
  const flag = load("src/lib/flags/definitions/htpr-9762-own-key-no-credit.ts", {});
  const module = load("src/lib/ai/ownKeyNoCredit.ts", {
    "@/app/api/ai/_lib/aiFunding": createAiFundingStub(),
    "@/lib/ai/chatStream/errors": errors,
    "@/lib/flags/definitions/htpr-9762-own-key-no-credit": flag,
    "@/lib/flags": { isFeatureEnabled: async (key, userId) => {
      checks.push([key, userId]);
      if (flagError) throw new Error("Flag store unavailable");
      return enabled;
    } },
  });
  return { module, flag, checks };
}

function mcpHarness({ provider = "byok:deepseek", failure = deepSeekNoBalance(), ...flagOptions } = {}) {
  const reports = [];
  const { module: ownKey, checks } = ownKeyModule(flagOptions);
  class ProjectAccessError extends Error {}
  class AiFeatureDisabledError extends Error {}
  const editorAi = {
    errorMessage: (error) => error.message,
    filterOneImagePass: (text) => ({ emit: text, leftover: "" }),
  };
  const draft = load("src/app/api/ai/_lib/taskWriterDraft.ts", {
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
    "@/lib/ai/ownKeyNoCredit": ownKey,
  }, { Date });
  const route = load("src/app/api/mcp/ai/task-writer/route.ts", {
    "@/app/api/ai/_lib/skillAccess": { AccountSkillAccessError: class extends Error {} },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId: "agent-fixture", teamScope: null }),
      checkMcpRouteRateLimit: async () => null,
    },
    "@/lib/errors/reportError": { reportError: async (report) => reports.push(report) },
    "next/server": { NextResponse: { json: Response.json } },
    zod: require("zod"),
    "@/lib/mcp/auth": { createUnauthorizedResponse: () => Response.json({}, { status: 401 }) },
    "@/app/api/ai/_lib/editorAi": editorAi,
    "@/app/api/ai/_lib/taskWriterRun": {
      AiFeatureDisabledError, ProjectAccessError,
      taskWriterRequestSchema: { parse: (body) => body },
    },
    "@/app/api/ai/_lib/taskWriterDraft": draft,
    "@/app/api/ai/_lib/aiErrorReport": { reportAiRequestError: async (report) => reports.push(report) },
    "@/lib/ai/ownKeyNoCredit": ownKey,
  });
  return {
    reports, checks,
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
  assert.deepEqual(h.checks, [[flagKey, 6]]);
});

test("retry wrappers around an own-key 402 still get the top-up answer", async () => {
  const h = mcpHarness({ failure: Object.assign(new Error("Failed after 3 attempts"), { lastError: deepSeekNoBalance() }) });
  const { status, body } = await h.post();
  assert.equal(status, 402);
  assert.equal(body.error, noCreditMessage);
  assert.equal(h.reports.length, 0);
});

test("flag off or unreadable keeps the old 500 and the error report", async () => {
  for (const options of [{ enabled: false }, { flagError: true }]) {
    const h = mcpHarness(options);
    const { status } = await h.post();
    assert.equal(status, 500);
    assert.equal(h.reports.length, 1);
  }
});

test("Hypertask-funded credit and other own-key failures still answer 500 and report", async () => {
  for (const options of [
    { provider: "gateway" },
    { provider: "platform:anthropic" },
    { failure: Object.assign(new Error("Upstream exploded"), { statusCode: 500 }) },
  ]) {
    const h = mcpHarness(options);
    const { status } = await h.post();
    assert.equal(status, 500);
    assert.equal(h.reports.length, 1);
  }
});

function tracingHarness(flagOptions = {}) {
  const { module: ownKey, checks } = ownKeyModule(flagOptions);
  const pending = [], rows = [], reports = [];
  const stubs = {
    "node:crypto": require("node:crypto"),
    "./tokenPassFallback": { createTokenPassFallbackMiddleware: () => ({ specificationVersion: "v4" }) },
    "@/lib/net/fetchWithoutBrotli": {},
    "@vercel/functions": { waitUntil: (promise) => pending.push(promise) },
    "./aiUsage": { logAiUsage: async (row) => rows.push(row) },
    "@/lib/ai/prompts/registry": { identifyPrompt: () => ({}) },
    "@/lib/telemetry/aiChatObservability": { recordAiChatTurn: async () => {} },
    "@/lib/errors/reportError": { reportError: async (report) => reports.push(report) },
    "@/lib/ai/chatStream/errors": {},
    "@/lib/ai/ownKeyNoCredit": ownKey,
    "@ai-sdk/anthropic": {}, "@ai-sdk/openai": {}, "@openrouter/ai-sdk-provider": {}, ai: {},
    "@/app/api/ai/_lib/sharedAllowance": { sharedAiAllowanceErrorMessage: () => null },
    "@/lib/aiModelOptions": {}, "@/lib/aiProviders": {},
    "@/lib/aiAllowancePolicy": {}, "@/lib/aiUsageClassification": {}, "@/lib/ai/customEndpoint": {},
  };
  stubs["@/app/api/ai/_lib/aiFunding"] = createAiFundingStub(stubs);
  const api = load("src/app/api/ai/_lib/modelProvider.ts", stubs, {
    performance, setTimeout, clearTimeout, ReadableStream, process,
  });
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

test("generation tracing still alerts for flag off and for Hypertask-funded credit", async () => {
  for (const [options, provider] of [[{ enabled: false }, "byok:deepseek"], [{}, "gateway"]]) {
    const h = tracingHarness(options);
    await failGeneration(h, { provider });
    const alerts = h.reports.filter((report) => report.message === "AI model generation failed");
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].extra.errorClass, "credit_exhausted");
  }
});

test("the flag is a small Everyone bugfix", () => {
  const { flag } = ownKeyModule();
  assert.equal(flag.default.key, flagKey);
  assert.equal(flag.default.kind, "bugfix");
  assert.equal(flag.default.defaultMode, "EVERYONE");
  assert.equal(flag.default.releaseRisk.risk, "small");
  assert.equal(flag.default.releaseRisk.highRisk, undefined);
});
