const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const { createJiti } = require("jiti");
const { withModelProviderModules } = require("./helpers/model-provider-modules.cjs");

const root = path.resolve(__dirname, "..");
const jiti = createJiti(__filename, { fsCache: false });
const safeMessage = "DeepSeek rejected your AI key. Update it in Settings > AI keys, then try again.";
const genericMessage = "Sorry, something went wrong while generating a response. Please try again.";

function load(file, stubs, globals = {}) {
  const filename = path.join(root, file);
  const code = jiti.transform({ source: fs.readFileSync(filename, "utf8"), filename, ts: true });
  const loaded = { exports: {} };
  const resolve = (id) => {
    if (Object.hasOwn(stubs, id)) return stubs[id];
    throw new Error(`Unexpected import: ${id}`);
  };
  const requireModule = withModelProviderModules(resolve, { ...globals, console, Error, Set });
  vm.runInNewContext(code, {
    module: loaded, exports: loaded.exports, require: requireModule, jitiImport: async (id) => requireModule(id),
    Error, Set, console, ...globals,
  }, { filename });
  return loaded.exports;
}

function authError(overrides = {}) {
  return Object.assign(new Error("Authentication Fails, Your api key: fixture-invalid is invalid (request_id: fixture-request)"), {
    name: "AI_APICallError", statusCode: 401,
    url: "https://api.deepseek.com/chat/completions", ...overrides,
  });
}

function harness({ failure = authError(), retryFailure } = {}) {
  const logs = { warn: [], error: [], info: [] };
  const reports = [], events = [], outcomes = [];
  const errors = load("src/lib/ai/chatStream/errors.ts", {
    "@/app/api/ai/_lib/aiFunding": require("./helpers/ai-funding-stub.cjs").createAiFundingStub(),
    "@/lib/api/errorMessage": { toErrorMessage: (error) => error.message },
    zod: { z: {} },
    "@/lib/errors/reportError": { reportError: async (report) => reports.push(report) },
    "@/lib/ai/tools/constants": {},
    "@/lib/flags": {},
  }, { console: Object.fromEntries(Object.keys(logs).map((level) => [level, (...args) => logs[level].push(args)])) });
  const reply = load("src/lib/ai/chatStream/modelReply.ts", {
    "@/lib/net/downloadWithoutBrotli": {},
    "@/app/api/ai/_lib/planGate": {},
    "@/app/api/ai/_lib/byokKeys": {},
    "@/app/api/ai/_lib/modelProvider": { configureAiModelUsage() {} },
    "@/lib/aiModelOptions": { resolveHaikuModelId: (id) => id, isHaiku55Model: () => false },
    "@/lib/aiProviders": {},
    "@/app/api/ai/_lib/heartbeatExecution": {},
    "@/app/api/ai/chat/stream/modelFallback": { previousModelForFailedStream: () => null },
    "@/app/api/ai/chat/stream/bulkTools": { hasVisibleCompletion: (chunks) => chunks.join("").trim().length > 0, buildEmptyCompletionSummary: () => "No reply" },
    "@/lib/ai/chatStream/errors": errors,
    "@/lib/ai/tools/constants": { MAX_TOOL_STEPS: 1 },
    "@/lib/ai/tools/deferredTools": { deferredChatTools: (tools) => ({ tools, prepareStep: undefined }) },
    "@/lib/flags": { isFeatureEnabled: async () => false },
    "@/lib/flags/keys": {},
    "@/lib/ai/chatStream/models": {},
    "@/lib/ai/chatStream/content": { withHigherEffort: (options) => options },
    "@/lib/ai/chatStream/thinkingChoice": { userThinkingChoice: async () => null },
    "@/lib/ai/tools/metadata": {},
    ai: { stepCountIs: () => ({}), streamText: ({ onError }) => ({ textStream: (async function* () {
      if (failure) await onError({ error: failure });
      else if (!retryFailure) yield "DeepSeek reply";
    })() }), generateText: async () => { throw retryFailure; } },
  }, { console: Object.fromEntries(Object.keys(logs).map((level) => [level, (...args) => logs[level].push(args)])) });
  const state = {
    dbUser: { id: 123 }, gatewayTags: { teamId: "team-fixture" },
    selected: { model: {}, resolvedModelId: "deepseek-flash", settings: {} },
    providerAbort: new AbortController(),
    send: (...event) => events.push(event), finish: (...event) => events.push(["finish", ...event]),
    recordTurnOutcome: (...outcome) => outcomes.push(outcome),
  };
  return { errors, logs, reports, events, outcomes,
    run: () => reply.generateModelReply(state, { instructions: "Fixture", messages: [], tools: {}, toolExecutions: [] }),
  };
}

test("direct DeepSeek invalid BYOK is an actionable warning, not an incident", async () => {
  const h = harness();
  await h.run();
  assert.equal(h.events[0][0], "error");
  assert.equal(h.events[0][1].content, safeMessage);
  assert.equal(h.events[1][0], "finish");
  assert.equal(h.events[1][1], "error");
  assert.equal(h.logs.warn.length, 1);
  assert.equal(h.logs.error.length, 0);
  assert.equal(h.reports.length, 0);
  assert.doesNotMatch(JSON.stringify([h.events, h.logs, h.outcomes]), /fixture-invalid|fixture-request/);
});

test("valid DeepSeek BYOK is still allowed to stream a reply", async () => {
  const h = harness({ failure: null });
  const reply = await h.run();
  assert.equal(reply.chunks.join(""), "DeepSeek reply");
  assert.deepEqual(JSON.parse(JSON.stringify(h.events)), [["content", { content: "DeepSeek reply" }]]);
});

test("SDK retry wrappers preserve the direct DeepSeek refusal", async () => {
  for (const failure of [new Error("wrapped", { cause: authError() }), { lastError: authError() }]) {
    const h = harness({ failure });
    await h.run();
    assert.equal(h.events[0][1].content, safeMessage);
    assert.equal(h.logs.warn.length, 1);
    assert.equal(h.reports.length, 0);
  }
});

test("platform gateway auth, other providers, and non-auth DeepSeek failures remain incidents", async () => {
  for (const failure of [
    authError({ url: "https://ai-gateway.vercel.sh/v1/chat/completions" }),
    authError({ url: "https://api.openai.com/v1/chat/completions" }),
    authError({ url: "https://api.deepseek.com.attacker.invalid/chat/completions" }),
    authError({ statusCode: 429 }), authError({ statusCode: 500 }),
    new Error("Authentication Fails, Your api key is invalid"),
  ]) {
    const h = harness({ failure });
    await h.run();
    assert.equal(h.events[0][1].content, genericMessage);
    assert.equal(h.logs.error.length, 1);
    assert.equal(h.reports.length, 1);
  }
});

test("included allowance refusal keeps its existing message and severity", async () => {
  const failure = Object.assign(new Error("Your included AI allowance is used up."), { name: "SharedAiAllowanceExceededError" });
  const h = harness({ failure });
  await h.run();
  assert.equal(h.events[0][1].content, failure.message);
  assert.equal(h.logs.info.length, 1);
  assert.equal(h.logs.warn.length, 0);
  assert.equal(h.reports.length, 0);
});

test("cyclic error wrappers terminate and remain ordinary incidents", async () => {
  const failure = new Error("Cyclic failure");
  failure.cause = failure;
  const h = harness({ failure });
  await h.run();
  assert.equal(h.events[0][1].content, genericMessage);
  assert.equal(h.reports.length, 1);
});

test("empty completion retry surfaces a rejected key without an incident", async () => {
  const h = harness({ failure: null, retryFailure: authError() });
  await h.run();
  assert.equal(h.events[0][1].content, safeMessage);
  assert.equal(h.events[1][0], "finish");
  assert.equal(h.logs.warn.length, 1);
  assert.equal(h.logs.error.length, 0);
  assert.equal(h.reports.length, 0);
});

function tracingHarness(options = {}) {
  const h = harness(options);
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
    "@/lib/ai/chatStream/errors": h.errors,
    "@ai-sdk/anthropic": {}, "@ai-sdk/openai": {}, "@openrouter/ai-sdk-provider": {}, ai: {},
    "@/app/api/ai/_lib/sharedAllowance": { sharedAiAllowanceErrorMessage: () => null },
    "@/lib/aiModelOptions": {}, "@/lib/aiProviders": {},
    "@/lib/aiAllowancePolicy": {}, "@/lib/aiUsageClassification": {}, "@/lib/ai/customEndpoint": {},
  };
  stubs["@/app/api/ai/_lib/aiFunding"] = require("./helpers/ai-funding-stub.cjs").createAiFundingStub(stubs);
  const api = load("src/app/api/ai/_lib/modelProvider.ts", stubs, {
    performance, setTimeout, clearTimeout, ReadableStream, process,
  });
  return { ...h, api, rows, tracingReports: reports, flush: async () => Promise.all(pending) };
}

test("tracing retains failed attempts without incidents for direct rejected keys", async () => {
  for (const method of ["generate", "stream", "stream-chunk"]) {
    const h = tracingHarness();
    const middleware = h.api.createUsageTracingMiddleware({ userId: 123, provider: "byok:deepseek", feature: "chat" }, "deepseek-flash");
    const failure = authError();
    const params = { prompt: [] };
    if (method === "stream-chunk") {
      const result = await middleware.wrapStream({ params, doStream: async () => ({ stream: new ReadableStream({ start(controller) {
        controller.enqueue({ type: "error", error: failure }); controller.close();
      } }) }) });
      for await (const chunk of result.stream) assert.equal(chunk.error, failure);
    } else {
      const invoke = async () => { throw failure; };
      await assert.rejects(method === "generate" ? middleware.wrapGenerate({ params, doGenerate: invoke }) : middleware.wrapStream({ params, doStream: invoke }), (error) => error === failure);
    }
    await h.flush();
    assert.equal(h.rows.length, 1);
    assert.equal(h.rows[0].outcome, "failed");
    assert.equal(h.tracingReports.length, 0);
  }
});

test("tracing preserves incidents for gateway failures", async () => {
  const h = tracingHarness({ failure: authError({ url: "https://ai-gateway.vercel.sh/v1/chat/completions" }) });
  const middleware = h.api.createUsageTracingMiddleware({ userId: 123, provider: "byok:deepseek", feature: "chat" }, "deepseek-flash");
  await assert.rejects(middleware.wrapGenerate({ params: { prompt: [] }, doGenerate: async () => { throw authError({ url: "https://ai-gateway.vercel.sh/v1/chat/completions" }); } }));
  await h.flush();
  assert.equal(h.rows.length, 1);
  assert.equal(h.tracingReports.length, 1);
});


test("successful traced generation remains unchanged", async () => {
  const h = tracingHarness();
  const middleware = h.api.createUsageTracingMiddleware({ userId: 123, provider: "byok:deepseek", feature: "chat" }, "deepseek-flash");
  const result = { finishReason: { unified: "stop" }, usage: { inputTokens: {}, outputTokens: {} } };
  assert.equal(await middleware.wrapGenerate({ params: { prompt: [] }, doGenerate: async () => result }), result);
  await h.flush();
  assert.equal(h.rows[0].outcome, "ok");
  assert.equal(h.tracingReports.length, 0);
});

test("tracing does not suppress other providers or non-chat failures", async () => {
  for (const context of [{ provider: "gateway", feature: "chat" }, { provider: "byok:deepseek", feature: "summary" }]) {
    const h = tracingHarness();
    const middleware = h.api.createUsageTracingMiddleware({ userId: 123, ...context }, "deepseek-flash");
    await assert.rejects(middleware.wrapGenerate({ params: { prompt: [] }, doGenerate: async () => { throw authError(); } }));
    await h.flush();
    assert.equal(h.tracingReports.length, 1);
  }
});


test("empty completion retry preserves gateway handling", async () => {
  const h = harness({ failure: null, retryFailure: authError({ url: "https://ai-gateway.vercel.sh/v1/chat/completions" }) });
  const reply = await h.run();
  assert.equal(reply.chunks.join(""), "No reply");
  assert.equal(h.reports.length, 1);
  assert.equal(h.logs.error.length, 1);
});
