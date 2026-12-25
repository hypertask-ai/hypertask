const assert = require("node:assert/strict");
const test = require("node:test");
const ai = require("ai");
const { loadModule } = require("./helpers/loadModule.cjs");

const catalog = loadModule("src/lib/aiModelOptions.ts");
const MANAGED_KEY = "vck_fixture_managed_gateway", GOOGLE_KEY = "google-platform-fixture", CUSTOMER_KEY = "google-customer-fixture";
const COOLDOWN_KEY = "ai-funding:google-credit-exhausted-until";
const DEPLETED = { status: 429, body: [{ error: { message: "Your prepayment credits are depleted.", status: "RESOURCE_EXHAUSTED" } }] };
const RATE_LIMITED = { status: 429, body: [{ error: { message: "You exceeded your current quota, please check your plan and billing details.", status: "RESOURCE_EXHAUSTED" } }] };
const PARAMS = { prompt: [{ role: "user", content: [{ type: "text", text: "hello" }] }], providerOptions: { gateway: { tags: ["chat"] }, google: { thinkingConfig: { thinkingBudget: 0 } } } };

function harness(t, { env = { GOOGLE_GENERATIVE_AI_API_KEY: GOOGLE_KEY }, googleError = null, allowPaid = false } = {}) {
  t.mock.property(process, "env", { ...env, ...(allowPaid && { HYPERTASK_ALLOW_PAID_VERCEL_GATEWAY_FALLBACK: "true" }) });
  const state = { googleError, google: [], gateway: [], usage: [], reports: [], allowance: [], pending: [], redis: new Map(), anthropicSpend: 0 };
  t.mock.method(console, "error", () => {});
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    state.google.push({ url: String(url), authorization: new Headers(init.headers).get("authorization"), body });
    if (state.googleError) return Response.json(state.googleError.body, { status: state.googleError.status });
    const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
    if (!body.stream) return Response.json({ id: "1", created: 1, model: body.model, choices: [{ index: 0, message: { role: "assistant", content: "ok:google" }, finish_reason: "stop" }], usage });
    const chunks = [{ id: "1", created: 1, model: body.model, choices: [{ index: 0, delta: { role: "assistant", content: "ok:google" }, finish_reason: null }] }, { id: "1", created: 1, model: body.model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage }];
    return new Response(`${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  });
  const finish = { usage: { inputTokens: { total: 10 }, outputTokens: { total: 5 } }, finishReason: { unified: "stop" } };
  const createGateway = () => (modelId) => {
    const reply = (params) => {
      const lane = params.providerOptions?.gateway?.only?.includes("token-pass") ? "token-pass" : "paid";
      state.gateway.push({ lane, modelId });
      return `ok:${lane}`;
    };
    return {
      specificationVersion: "v4", provider: "gateway", modelId, supportedUrls: {},
      doGenerate: async (params) => ({ content: [{ type: "text", text: reply(params) }], ...finish }),
      doStream: async (params) => ({ stream: ReadableStream.from([{ type: "text-delta", id: "1", delta: reply(params) }, { type: "finish", ...finish }]) }),
    };
  };
  const options = { cache: new Map() };
  const stubs = {
    ai: { ...ai, createGateway },
    "@/lib/prisma": { default: {} },
    "@/lib/redis": { getRedis: async () => ({ get: async (key) => state.redis.get(key) ?? null, set: async (key, value) => { state.redis.set(key, value); return "OK"; }, incrby: async () => { state.anthropicSpend += 1; }, expire: async () => 1 }) },
    "@vercel/functions": { waitUntil: (promise) => state.pending.push(promise) },
    "@/lib/net/fetchWithoutBrotli": { fetchWithoutBrotli: fetch },
    "./aiUsage": { logAiUsage: async (row) => state.usage.push(row) },
    "@/lib/telemetry/aiChatObservability": { recordAiChatTurn: async () => {} },
    "@/lib/errors/reportError": { reportError: async (report) => state.reports.push(report) },
    "@/app/api/ai/_lib/sharedAllowance": { createSharedAllowanceMiddleware: (args) => { state.allowance.push(args); return { specificationVersion: "v4" }; }, gatewayCatalogModelSlug: (slug) => slug, modelPricing: async () => null, modelCostUsd: () => 0, sharedAiAllowanceErrorMessage: () => null, teamAllowanceSnapshot: async () => null },
  };
  stubs["@/app/api/ai/_lib/aiFunding"] = loadModule("src/app/api/ai/_lib/aiFunding.ts", stubs, options);
  const provider = loadModule("src/app/api/ai/_lib/modelProvider.ts", stubs, options);
  provider.registerManagedGatewayKey(MANAGED_KEY);
  state.model = (id = "gemini-4-neon", { credential = MANAGED_KEY, auto = false } = {}) => {
    const option = catalog.getAiModelOptionById(id);
    const model = provider.resolveAiModel("gateway", option.model, credential, option);
    provider.configureAiModelUsage(model, { teamId: "team-1", userId: 985, feature: "chat", ...(auto ? { autoTokenPassModels: ["deepseek/deepseek-v4.1-flash"] } : {}) });
    return model;
  };
  state.gatewayModel = (slug) => provider.resolveGatewayModel(slug, MANAGED_KEY);
  state.flush = async () => { await Promise.all(state.pending.splice(0)); await new Promise((resolve) => setTimeout(resolve, 10)); };
  return state;
}

async function invoke(model, mode = "generate", params = PARAMS) {
  if (mode === "generate") return (await model.doGenerate(params)).content[0].text;
  const parts = await Array.fromAsync((await model.doStream(params)).stream);
  const failure = parts.find((part) => part.type === "error");
  if (failure) throw failure.error;
  return parts.map((part) => part.type === "text-delta" ? part.delta : "").join("");
}

test("Gemini 4 Neon is a selectable model with its own class and direct id", () => {
  const option = catalog.getAiModelOptionById("gemini-4-neon");
  assert.equal(option.model, "google/gemini-4-neon"); assert.equal(option.directModel, "gemini-4-neon");
  assert.equal(catalog.isAiModelOptionVisible(option, true), true);
  assert.deepEqual(catalog.aiModelDefinitions.filter((model) => model.modelClass === "gemini-neon").map((model) => model.key), ["gemini-4-neon"]);
});

const googleIds = catalog.aiModelOptions.filter((option) => option.model.startsWith("google/")).map((option) => option.id);
for (const envKey of ["GOOGLE_GENERATIVE_AI_API_KEY", "GEMINI_API_KEY"]) for (const mode of ["generate", "stream"]) {
  test(`${envKey} funds every Gemini chat model directly, ${mode}`, async (t) => {
    const h = harness(t, { env: { [envKey]: GOOGLE_KEY } });
    for (const id of googleIds) assert.equal(await invoke(h.model(id), mode), "ok:google");
    await h.flush();
    assert.deepEqual(h.google.map((call) => call.body.model), googleIds);
    for (const call of h.google) {
      assert.equal(call.url, "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
      assert.equal(call.authorization, `Bearer ${GOOGLE_KEY}`);
      assert.equal(call.body.reasoning_effort, "low");
    }
    assert.deepEqual(h.gateway, []); assert.deepEqual(new Set(h.usage.map((row) => row.provider)), new Set(["platform:google"]));
    assert.equal(h.allowance.at(-1).isDirectAnthropic(), true); assert.equal(h.anthropicSpend, 0);
  });
}

test("disabled thinking translates to reasoning_effort none on direct Google", async (t) => {
  const h = harness(t);
  await invoke(h.gatewayModel("google/gemini-4-neon"), "generate", PARAMS);
  assert.equal(h.google[0].body.reasoning_effort, "none");
});

test("tool history carries the signature Google requires on each step's first call", async (t) => {
  const h = harness(t);
  const call = (toolCallId) => ({ type: "tool-call", toolCallId, toolName: "find", input: {} });
  const result = (toolCallId) => ({ type: "tool-result", toolCallId, toolName: "find", output: { type: "text", value: "x" } });
  await invoke(h.model(), "generate", { ...PARAMS, prompt: [...PARAMS.prompt, { role: "assistant", content: [call("a"), call("b")] }, { role: "tool", content: [result("a"), result("b")] }] });
  const [first, second] = h.google[0].body.messages.find((message) => message.tool_calls).tool_calls;
  assert.equal(first.extra_content.google.thought_signature, "skip_thought_signature_validator");
  assert.equal(second.extra_content, undefined);
});

for (const mode of ["generate", "stream"]) {
  test(`depleted Google credit cools down only Google, ${mode}`, async (t) => {
    const h = harness(t, { googleError: DEPLETED, allowPaid: true });
    assert.equal(await invoke(h.model(), mode), "ok:paid"); assert.equal(await invoke(h.model(), mode), "ok:paid");
    assert.equal(h.google.length, 1); assert.deepEqual([...h.redis.keys()].filter((key) => key.endsWith("exhausted-until")), [COOLDOWN_KEY]);
    h.googleError = null; t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 15 * 60 * 1000 + 1 });
    assert.equal(await invoke(h.model(), mode), "ok:google");
  });
  test(`paid gateway stays closed after a Google failure unless enabled, ${mode}`, async (t) => {
    const h = harness(t, { googleError: DEPLETED });
    await assert.rejects(invoke(h.model(), mode)); await assert.rejects(invoke(h.model(), mode), /exhausted/);
    assert.deepEqual(h.gateway, []); assert.equal(await invoke(h.model("gemini-4-neon", { auto: true }), mode), "ok:token-pass");
    await h.flush(); assert.ok(h.reports.some((report) => report.extra?.cause === "google_error"));
  });
}

test("a rate limit does not start the credit cooldown", async (t) => {
  const h = harness(t, { googleError: RATE_LIMITED });
  await assert.rejects(invoke(h.model())); assert.equal(h.redis.has(COOLDOWN_KEY), false);
  h.googleError = null; assert.equal(await invoke(h.model()), "ok:google");
});

test("customer keys, image models and missing platform keys keep their own route", async (t) => {
  const h = harness(t, { allowPaid: true });
  await invoke(h.model("gemini-4-neon", { credential: CUSTOMER_KEY })); assert.equal(h.google[0].authorization, `Bearer ${CUSTOMER_KEY}`);
  assert.equal(await invoke(h.model("gemini-4-neon", { credential: "vck_customer_fixture" })), "ok:paid");
  assert.equal(await invoke(h.gatewayModel("google/gemini-3-pro-image")), "ok:paid");
  delete process.env.GOOGLE_GENERATIVE_AI_API_KEY; assert.equal(await invoke(h.model()), "ok:paid");
  await h.flush(); assert.equal(h.google.length, 1); assert.deepEqual(h.usage.map((row) => row.provider), ["byok:google", "gateway", "gateway", "gateway"]);
});
