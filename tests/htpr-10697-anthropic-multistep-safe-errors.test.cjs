const test = require("node:test");
const assert = require("node:assert/strict");
const ai = require("ai");
const { createAnthropic } = require("@ai-sdk/anthropic");
const { z } = require("zod");
const { loadModule: load } = require("./helpers/loadModule.cjs");

const SECRET = "sk-ant-secret private inbox text";

function anthropicModel(respond) {
  const bodies = [];
  const { createFundingAnthropicLanguageModel } = load("src/app/api/ai/_lib/aiFunding.ts", {
    "@/lib/prisma": {},
    "@/lib/redis": {},
    "@/lib/errors/reportError": {},
    "@ai-sdk/anthropic": {
      createAnthropic: (options) => createAnthropic({
        ...options,
        fetch: async (_url, init) => {
          bodies.push(JSON.parse(init.body));
          return respond(bodies.length);
        },
      }),
    },
  });
  return { bodies, model: createFundingAnthropicLanguageModel("claude-sonnet-5-6", "fixture-key") };
}

function message(content, stop_reason) {
  return Response.json({
    id: "m", type: "message", role: "assistant", model: "claude-sonnet-5-6", content,
    stop_reason, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 },
  });
}

function strings(value) {
  if (typeof value === "string") return [value];
  return value && typeof value === "object" ? Object.values(value).flatMap(strings) : [];
}

test("four direct Anthropic steps never replay blank text or broken unicode", async () => {
  const steps = [
    [{ type: "text", text: "\n\n" }, { type: "tool_use", id: "a", name: "read", input: { mode: "text" } }],
    [{ type: "text", text: "Checking 😀" }, { type: "tool_use", id: "b", name: "read", input: { mode: "throw" } }],
    [{ type: "tool_use", id: "c", name: "read", input: { mode: "\ud83d" } }],
  ];
  const { bodies, model } = anthropicModel((n) =>
    steps[n - 1] ? message(steps[n - 1], "tool_use") : message([{ type: "text", text: "Done" }], "end_turn"));
  const result = await ai.generateText({
    model, prompt: "What's important in my inbox?", maxRetries: 0, stopWhen: ai.stepCountIs(6),
    tools: {
      read: ai.tool({
        inputSchema: z.object({ mode: z.string() }),
        execute: async ({ mode }) => {
          if (mode === "throw") throw new Error("cut 😀".slice(0, 5));
          return "cut 😀".slice(0, 5);
        },
      }),
    },
  });
  assert.equal(result.text, "Done");
  assert.equal(bodies.length, 4);
  const last = bodies.at(-1).messages;
  for (const text of strings(last)) assert.doesNotMatch(text, /[\uD800-\uDFFF]/u);
  const blocks = last.flatMap(({ content }) => content);
  assert.deepEqual(blocks.filter(({ type }) => type === "text").map(({ text }) => text), ["What's important in my inbox?", "Checking 😀"]);
  assert.deepEqual(blocks.filter(({ type }) => type === "tool_use").map(({ id }) => id), ["a", "b", "c"]);
  assert.deepEqual(blocks.filter(({ type }) => type === "tool_result").map(({ tool_use_id }) => tool_use_id), ["a", "b", "c"]);
});

test("an assistant message holding only blank text is dropped and binary parts survive", () => {
  const { repairAnthropicPrompt } = load("src/app/api/ai/_lib/anthropicPromptRepair.ts");
  const data = new Uint8Array([1, 2]);
  const user = { role: "user", content: [{ type: "file", mediaType: "image/png", data }] };
  const repaired = repairAnthropicPrompt([user, { role: "assistant", content: [{ type: "text", text: " \n" }] }]);
  assert.equal(repaired.length, 1);
  assert.equal(repaired[0].content[0].data, data);
});

test("a rejected Anthropic request keeps its status and type but no provider text", async () => {
  const { model } = anthropicModel(() => Response.json(
    { type: "error", error: { type: "invalid_request_error", message: SECRET } }, { status: 400 },
  ));
  const error = await ai.generateText({ model, prompt: SECRET, maxRetries: 0 }).then(() => assert.fail(), (caught) => caught);
  assert.equal(error.message, "provider_error");
  assert.equal(error.statusCode, 400);
  assert.equal(error.providerErrorType, "invalid_request_error");
  const exposed = JSON.stringify(Object.getOwnPropertyNames(error).map((key) => error[key]));
  assert.ok(!exposed.includes("sk-ant") && !exposed.includes("private inbox"));

  const reports = [];
  const { reportHandledChatError } = load("src/lib/ai/chatStream/errors.ts", {
    "@/lib/errors/reportError": { reportError: async (report) => reports.push(report) },
  });
  await reportHandledChatError(error, "model-stream");
  assert.equal(reports[0].message, "AI chat request failed (provider_error, status=400, type=invalid_request_error)");
  assert.equal(reports[0].extra.statusCode, 400);
  assert.equal(reports[0].extra.providerErrorType, "invalid_request_error");
});

test("provider error types come only from the allowlist", () => {
  const { extractProviderErrorType } = load("src/app/api/ai/_lib/providerErrorDetails.ts");
  const body = (error) => ({ responseBody: JSON.stringify({ error }) });
  assert.equal(extractProviderErrorType({ data: { error: { type: "rate_limit_error" } } }), "rate_limit_error");
  assert.equal(extractProviderErrorType({ lastError: body({ type: "overloaded_error" }) }), "overloaded_error");
  assert.equal(extractProviderErrorType(body({ type: "invalid_request_error", code: "context_length_exceeded" })), "context_length_exceeded");
  assert.equal(extractProviderErrorType(body({ type: SECRET })), "unknown");
  assert.equal(extractProviderErrorType({ responseBody: SECRET }), "unknown");
  assert.equal(extractProviderErrorType(null), "unknown");
});

test("$ai_generation capture carries the real provider status and type", () => {
  const { buildAiChatTurnCapture } = load("src/lib/telemetry/aiChatObservability.ts", { "posthog-node": {} });
  const turn = { userId: 1, model: "m", provider: "byok:claude", traceId: "t", outcome: "failed", latencyMs: 218 };
  const providerError = { errorClass: "provider_error", statusCode: 400, providerErrorType: "invalid_request_error" };
  const { properties } = buildAiChatTurnCapture({ ...turn, providerError }, "production");
  assert.equal(properties.$ai_http_status, 400);
  assert.equal(properties.ht_provider_status, 400);
  assert.equal(properties.ht_provider_error_type, "invalid_request_error");
  assert.equal(buildAiChatTurnCapture(turn, "production").properties.$ai_http_status, 500);
});
