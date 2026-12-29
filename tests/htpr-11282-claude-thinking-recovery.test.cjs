const test = require("node:test");
const assert = require("node:assert/strict");
const ai = require("ai");
const { createAnthropic } = require("@ai-sdk/anthropic");
const { z } = require("zod");
const { loadModule: load } = require("./helpers/loadModule.cjs");

const { CORE_CHAT_TOOL_NAMES, deferredChatTools } = load("src/lib/ai/tools/deferredTools.ts", {
  "@/lib/mcp-server/deferred-tools": { searchToolCatalog: () => [] },
});
const ROWS = "hypertask_show_ticket_rows";
const BOUND = "messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation.";
const DISABLED = "thinking.type.disabled is not supported by this model";
const SCHEMA = "tools.2.custom.input_schema: JSON schema is invalid";
const describeStep = [
  { type: "thinking", thinking: "", signature: "sig-1" },
  { type: "tool_use", id: "toolu_1", name: "hypertask_describe_tool", input: { name: "hypertask_list_views" } },
];

const badRequest = (message) => Response.json({ type: "error", error: { type: "invalid_request_error", message } }, { status: 400 });
const blocksOf = (body) => body.messages.flatMap(({ content }) => content);
const hasThinking = (body) => blocksOf(body).some(({ type }) => type === "thinking" || type === "redacted_thinking");

function reply(body, content, stop_reason) {
  const usage = { input_tokens: 1, output_tokens: 1 };
  const message = { id: "m", type: "message", role: "assistant", model: "claude-sonnet-5-6", content, stop_reason, stop_sequence: null, usage };
  if (!body.stream) return Response.json(message);
  const deltas = {
    thinking: (block) => ({ type: "signature_delta", signature: block.signature }),
    tool_use: (block) => ({ type: "input_json_delta", partial_json: JSON.stringify(block.input) }),
    text: (block) => ({ type: "text_delta", text: block.text }),
  };
  const starts = {
    thinking: { type: "thinking", thinking: "", signature: "" },
    text: { type: "text", text: "" },
  };
  const events = [
    { type: "message_start", message: { ...message, content: [], stop_reason: null } },
    ...content.flatMap((block, index) => [
      { type: "content_block_start", index, content_block: starts[block.type] ?? { ...block, input: {} } },
      { type: "content_block_delta", index, delta: deltas[block.type](block) },
      { type: "content_block_stop", index },
    ]),
    { type: "message_delta", delta: { stop_reason, stop_sequence: null }, usage },
    { type: "message_stop" },
  ];
  return new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
}

function claude56({ secondStep } = {}) {
  const bodies = [];
  const { createFundingAnthropicLanguageModel } = load("src/app/api/ai/_lib/aiFunding.ts", {
    "@/lib/prisma": {}, "@/lib/redis": {}, "@/lib/errors/reportError": {},
    "@ai-sdk/anthropic": { createAnthropic: (options) => createAnthropic({ ...options, fetch: async (_url, init) => {
      const body = JSON.parse(init.body);
      bodies.push(body);
      if (body.thinking?.type === "disabled") return badRequest(DISABLED);
      if (bodies.length === 1) return reply(body, describeStep, "tool_use");
      if (secondStep) return badRequest(secondStep);
      const toolsChanged = JSON.stringify(body.tools) !== JSON.stringify(bodies[0].tools);
      if (toolsChanged && hasThinking(body)) return badRequest(BOUND);
      return reply(body, [{ type: "text", text: "Two saved views." }], "end_turn");
    } }) },
  });
  return { bodies, model: createFundingAnthropicLanguageModel("claude-sonnet-5-6", "fixture-key") };
}

const fixtureTool = () => ai.tool({ description: "Fixture", inputSchema: z.object({}).strict(), execute: async () => ({ success: true }) });
const turn = (model) => ({
  model, prompt: "Show my views", maxRetries: 0, stopWhen: ai.stepCountIs(4),
  providerOptions: { anthropic: { thinking: { type: "adaptive" }, effort: "low" } },
  ...deferredChatTools({ hypertask_list_tasks: fixtureTool(), hypertask_list_views: fixtureTool() }),
});
const run = {
  generateText: async (model) => (await ai.generateText(turn(model))).text,
  streamText: async (model) => {
    let failure;
    let text = "";
    for await (const part of ai.streamText({ ...turn(model), onError: () => {} }).fullStream) {
      if (part.type === "error") failure = part.error;
      if (part.type === "text-delta") text += part.text;
    }
    if (failure) throw failure;
    return text;
  },
};

test("ticket rows are active from the first step only when the turn offers them", () => {
  assert.ok(CORE_CHAT_TOOL_NAMES.includes(ROWS));
  assert.ok(deferredChatTools({ [ROWS]: fixtureTool() }).prepareStep().activeTools.includes(ROWS));
  assert.ok(!deferredChatTools({ hypertask_list_tasks: fixtureTool() }).prepareStep().activeTools.includes(ROWS));
});

test("retry stripping keeps other parts and settings and drops thinking-only messages", () => {
  const { stripThinkingForAnthropicRetry } = load("src/app/api/ai/_lib/anthropicPromptRepair.ts");
  const user = { role: "user", content: [{ type: "text", text: "Hi" }] };
  const reasoning = { type: "reasoning", text: "" };
  const call = { type: "tool-call", toolCallId: "a", toolName: "read", input: {} };
  const providerOptions = { anthropic: { thinking: { type: "adaptive" }, effort: "high" } };
  const params = { providerOptions, prompt: [user, { role: "assistant", content: [reasoning] }, { role: "assistant", content: [reasoning, call] }] };
  assert.deepEqual(stripThinkingForAnthropicRetry(params), { providerOptions, prompt: [user, { role: "assistant", content: [call] }] });
});

for (const [name, execute] of Object.entries(run)) {
  test(`${name} finishes the turn after a mid-turn tool change invalidates thinking`, async () => {
    const { bodies, model } = claude56();
    assert.equal(await execute(model), "Two saved views.");
    assert.equal(bodies.length, 3);
    const [, rejected, retried] = bodies;
    assert.ok(hasThinking(rejected) && !hasThinking(retried));
    assert.deepEqual(blocksOf(retried).map(({ type }) => type), ["text", "tool_use", "tool_result"]);
    assert.deepEqual([retried.thinking, retried.output_config, retried.tools], [rejected.thinking, rejected.output_config, rejected.tools]);
    assert.equal(retried.thinking.type, "adaptive");
  });

  for (const [message, reason, calls] of [[SCHEMA, "tool_schema_invalid", 2], [BOUND, "thinking_block_invalid", 3]]) {
    test(`${name} surfaces ${reason} after ${calls} requests without looping`, async () => {
      const { bodies, model } = claude56({ secondStep: message });
      const error = await execute(model).then(() => assert.fail(), (caught) => caught);
      assert.equal(error.providerErrorReason, reason);
      assert.equal(error.message, "provider_error");
      assert.equal(bodies.length, calls);
    });
  }
}
