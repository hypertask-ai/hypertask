const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const ai = require("ai");
const { createAnthropic } = require("@ai-sdk/anthropic");
const { loadModule: load } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
const SECRET = "sk-ant-secret private inbox text";
const TOO_LARGE = "This chat or ticket batch is too large for one AI turn. Start a new chat or ask about fewer items at once.";
const NOTE = "[truncated to fit model context]";
const rejection = (message, type = "invalid_request_error", statusCode = 400) => ({ statusCode, responseBody: JSON.stringify({ type: "error", error: { type, message } }) });
const toolMsg = (toolCallId, output) => ({ role: "tool", content: [{ type: "tool-result", toolCallId, toolName: "read", output }] });
const outOf = (m) => m.content[0].output;

test("provider reasons, paths, and boundary telemetry classify safely without leaks", async () => {
  const { providerErrorDetails, withProviderErrorDetails } = load("src/app/api/ai/_lib/providerErrorDetails.ts");
  const cases = [
    ["prompt_too_long", "prompt is too long: 208310 tokens > 200000 maximum"], ["thinking_block_invalid", "messages.3.content.0.type: Expected `thinking` or `redacted_thinking`, but found `tool_use`", "messages.3.content.0.type"],
    ["tool_use_result_mismatch", "messages.2: `tool_use` ids were found without `tool_result` blocks immediately after: toolu_1", "messages.2"], ["tool_schema_invalid", "tools.12.custom.input_schema.properties.client_secret_name: JSON schema is invalid", "tools.12.custom.input_schema"],
    ["empty_content_block", "messages: text content blocks must be non-empty"], ["cache_control_limit", "A maximum of 4 blocks with cache_control may be provided. Found 5."],
    ["unsupported_parameter", "temperature: Extra inputs are not permitted"], ["invalid_media", "messages.0.content.1.image.source.base64.data: Could not process image"],
    ["credit_balance_low", "Your credit balance is too low to access the Anthropic API."], ["invalid_json_or_utf8", "The request body is not valid JSON: invalid high surrogate"], ["unknown", "Something new happened"],
  ];
  for (const [reason, msg, expectedPath] of cases) {
    const res = providerErrorDetails(rejection(`${msg} ${SECRET}`));
    assert.equal(res.providerErrorReason, reason);
    if (expectedPath) assert.equal(res.providerErrorPath, expectedPath);
    const report = withProviderErrorDetails("AI chat request failed", res);
    assert.equal(report.includes(`reason=${reason}`), reason !== "unknown");
    assert.doesNotMatch(JSON.stringify(res) + report, /sk-ant|private inbox|toolu_|208310|client_secret/);
  }
  assert.equal(providerErrorDetails(rejection("Too big", "request_too_large", 413)).providerErrorReason, "prompt_too_long");
  const { createFundingAnthropicLanguageModel } = load("src/app/api/ai/_lib/aiFunding.ts", {
    "@/lib/prisma": {}, "@/lib/redis": {}, "@/lib/errors/reportError": {},
    "@ai-sdk/anthropic": { createAnthropic: (o) => createAnthropic({ ...o, fetch: async () => Response.json({ type: "error", error: { type: "invalid_request_error", message: `tools.4.custom.input_schema: JSON schema is invalid ${SECRET}` } }, { status: 400 }) }) },
  });
  const err = await ai.generateText({ model: createFundingAnthropicLanguageModel("claude-sonnet-5-6", "fixture-key"), prompt: SECRET, maxRetries: 0 }).then(() => assert.fail(), (e) => e);
  assert.equal(err.providerErrorReason, "tool_schema_invalid");
  assert.equal(err.providerErrorPath, "tools.4.custom.input_schema");
  assert.doesNotMatch(JSON.stringify(Object.getOwnPropertyNames(err).map((k) => err[k])), /sk-ant|private inbox/);
  const { properties } = load("src/lib/telemetry/aiChatObservability.ts", { "posthog-node": {} }).buildAiChatTurnCapture({ userId: 1, model: "m", provider: "byok:claude", traceId: "t", outcome: "failed", latencyMs: 1, providerError: providerErrorDetails(err) }, "production");
  assert.deepEqual([properties.ht_provider_error_reason, properties.ht_provider_error_path], ["tool_schema_invalid", "tools.4.custom.input_schema"]);
});

test("prompt repair preserves tool protocol metadata, nested objects, thinking blocks, and budget", () => {
  const { repairAnthropicPrompt, MAX_TOOL_RESULT_CHARS, MIN_TOOL_RESULT_CHARS, MAX_TOTAL_TOOL_RESULT_CHARS } = load("src/app/api/ai/_lib/anthropicPromptRepair.ts");
  const inbox = { success: true, user_notifications: Array.from({ length: 200 }, (_, id) => ({ id, comment_text: "x".repeat(450) })), next_cursor: { token: "cur-1", offset: 50 }, next_offset: 50, list_token: "tok-1" };
  const page = { success: true, page: { id: 7, title: "Spec", content: "y".repeat(80_000) } };
  const reasoning = { type: "reasoning", text: "", providerOptions: { anthropic: { signature: "sig\ud83d", redactedData: "abc" } } };
  const call = { type: "tool-call", toolCallId: "a", toolName: "read", input: {} };
  const [user, asst, jsonMsg, pageMsg, blankMsg] = repairAnthropicPrompt([
    { role: "user", content: [{ type: "text", text: " \n" }] },
    { role: "assistant", content: [reasoning, { type: "text", text: "\n" }, call] },
    toolMsg("a", { type: "json", value: inbox }), toolMsg("p", { type: "json", value: page }), toolMsg("b", { type: "text", value: "" }),
  ]);
  assert.deepEqual([user.content, asst.content, outOf(blankMsg).value], [[{ type: "text", text: "(empty)" }], [reasoning, call], "(empty)"]);
  const capped = outOf(jsonMsg).value;
  const cappedPage = outOf(pageMsg).value;
  assert.deepEqual([capped.truncated, capped.note, capped.next_cursor, capped.next_offset, capped.list_token, capped.user_notifications.length], [true, NOTE, inbox.next_cursor, 50, "tok-1", 200]);
  assert.ok(JSON.stringify(capped).length <= MAX_TOOL_RESULT_CHARS && cappedPage.page?.id === 7 && cappedPage.page?.title === "Spec" && JSON.stringify(cappedPage).length <= MAX_TOOL_RESULT_CHARS);
  const sizes = repairAnthropicPrompt(Array.from({ length: 10 }, (_, i) => toolMsg(`c${i}`, { type: "text", value: String(i).repeat(100_000) }))).map((m) => outOf(m).value.length);
  assert.ok(sizes.at(-1) === MAX_TOOL_RESULT_CHARS && sizes[0] === MIN_TOOL_RESULT_CHARS && sizes.reduce((a, b) => a + b, 0) <= MAX_TOTAL_TOOL_RESULT_CHARS + 10 * MIN_TOOL_RESULT_CHARS);
});

test("chat errors and monitors surface credit, size, and distinct client outages", async () => {
  const { userFacingErrorMessage } = load("src/lib/ai/chatStream/errors.ts", { "@/lib/errors/reportError": { reportError: async () => {} } });
  assert.match(userFacingErrorMessage(Object.assign(new Error("Your credit balance is too low to access the Anthropic API."), { statusCode: 400 }), "model-stream", "byok:claude", true), /Your Claude key has run out of credit/);
  assert.equal(userFacingErrorMessage(Object.assign(new Error("provider_error"), { statusCode: 400, providerErrorReason: "prompt_too_long" }), "model-stream", "byok:claude", true), TOO_LARGE);
  const { findOutages, describeOutage, posthogApiKey } = await import(path.join(root, ".github/scripts/client-ai-health-monitor.mjs"));
  assert.match(describeOutage(findOutages([["ai_chat_turn", "team_a", "", "byok:claude", "claude-sonnet-5-6", 1, 9, ["provider_error"], ["400", "secret"], ["tool_schema_invalid", SECRET], 1]])[0]), /Provider status: 400<br>Error reason: tool_schema_invalid</);
  assert.equal(posthogApiKey({ POSTHOG_READONLY_API_KEY: " read ", POSTHOG_FULL_API_KEY: "full" }), "read");
  const { parseClientAiOutages } = await import(path.join(root, ".claude/skills/ship/scripts/error-collector/sources/posthog.mjs"));
  const [evA, evB] = parseClientAiOutages({ results: [
    ["team-aaaaaaaa-1111", "", "byok:claude", "claude-sonnet-5-6", 1, 9, 1, "2026-12-28 11:07:13", ["provider_error"], ["400"], ["prompt_too_long", SECRET]],
    ["team-bbbbbbbb-2222", "", "byok:claude", "claude-sonnet-5-6", 1, 9, 1, "2026-12-28 11:07:13", ["provider_error"], ["400"], ["prompt_too_long"]],
  ] });
  assert.ok(evA.message !== evB.message && /team team-aaaaaaaa/.test(evA.message) && !/secret|private/.test(JSON.stringify(evA)));
});
