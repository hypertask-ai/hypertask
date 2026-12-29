const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const tick = () => new Promise((resolve) => setImmediate(resolve));

function harness({ heartbeatExecutionId, omitFlags = false } = {}) {
  const started = [];
  const gates = {};
  const seen = { usage: [], haiku: [], streams: 0, outcomes: [] };
  const wait = (name) => {
    const { promise, resolve, reject } = Promise.withResolvers();
    gates[name] = { resolve, reject };
    return (...args) => {
      started.push(name);
      seen[name] = args;
      return promise;
    };
  };
  const { generateModelReply } = loadModule("src/lib/ai/chatStream/modelReply.ts", {
    ai: {
      stepCountIs: (count) => count,
      streamText: () => {
        seen.streams++;
        return { textStream: (async function* () { yield "Hello"; })() };
      },
    },
    "@/lib/net/downloadWithoutBrotli": {},
    "@/app/api/ai/_lib/planGate": omitFlags ? {} : {
      haiku55ModelEnabled: wait("haiku55"),
      backgroundClaudeModelEnabled: wait("sameModelRetry"),
    },
    "@/app/api/ai/_lib/byokKeys": {},
    "@/app/api/ai/_lib/modelProvider": {
      configureAiModelUsage: (model, usage) => seen.usage.push(usage),
    },
    "@/lib/aiModelOptions": {
      resolveHaikuModelId: (id, enabled) => {
        seen.haiku.push([id, enabled]);
        return enabled ? "resolved-haiku" : id;
      },
    },
    "@/lib/aiProviders": {},
    "@/app/api/ai/_lib/heartbeatExecution": {},
    "@/app/api/ai/chat/stream/modelFallback": {},
    "@/app/api/ai/chat/stream/bulkTools": { hasVisibleCompletion: (chunks) => chunks.length > 0 },
    "@/lib/ai/chatStream/errors": {},
    "@/lib/ai/chatStream/types": {},
    "@/lib/ai/tools/constants": { MAX_TOOL_STEPS: 20 },
    "@/lib/ai/tools/deferredTools": { deferredChatTools: () => ({}) },
    "@/lib/ai/chatStream/models": {},
    "@/lib/ai/chatStream/thinkingChoice": { userThinkingChoice: wait("thinking") },
    "@/lib/ai/chatStream/content": {},
    "@/lib/ai/tools/metadata": {},
  });
  const state = {
    dbUser: { id: 7 },
    heartbeatExecutionId,
    gatewayTags: {},
    body: { modelOptionId: "model-choice" },
    selected: { model: {}, resolvedModelId: "original-model" },
    providerAbort: new AbortController(),
    send() {},
    recordTurnOutcome: (outcome) => seen.outcomes.push(outcome),
  };
  const pending = generateModelReply(state, { instructions: "", messages: [], tools: {}, toolExecutions: [] });
  return { started, gates, seen, state, pending };
}

test("both model flags and the thinking preference start together and all reach the reply", async () => {
  const { started, gates, seen, state, pending } = harness();
  await tick();
  assert.deepEqual([...started].sort(), ["haiku55", "sameModelRetry", "thinking"]);
  assert.deepEqual(seen.haiku55, [7]);
  assert.deepEqual(seen.sameModelRetry, [7]);
  assert.deepEqual(seen.thinking, [7, "model-choice"]);

  gates.thinking.resolve("high");
  gates.sameModelRetry.resolve(true);
  await tick();
  assert.equal(seen.streams, 0);
  gates.haiku55.resolve(true);

  assert.deepEqual(await pending, { chunks: ["Hello"], ticketRowsAllowed: true });
  assert.deepEqual(seen.haiku, [["original-model", true]]);
  assert.equal(state.selected.resolvedModelId, "resolved-haiku");
  assert.equal(seen.usage.length, 1);
  assert.equal(seen.usage[0].reasoningEffort, "high");
  assert.equal(seen.usage[0].userReasoning, true);
  assert.deepEqual(seen.outcomes, ["ok"]);
});

test("a heartbeat turn overlaps the model flags and never looks up the thinking preference", async () => {
  const { started, gates, seen, pending } = harness({ heartbeatExecutionId: "heartbeat-1" });
  await tick();
  assert.deepEqual([...started].sort(), ["haiku55", "sameModelRetry"]);

  gates.sameModelRetry.resolve(false);
  gates.haiku55.resolve(false);
  assert.deepEqual((await pending).chunks, ["Hello"]);
  assert.equal(started.includes("thinking"), false);
  assert.equal(seen.usage[0].reasoningFeature, "heartbeat");
  assert.equal(Object.hasOwn(seen.usage[0], "reasoningEffort"), false);
  assert.equal(Object.hasOwn(seen.usage[0], "userReasoning"), false);
});

test("missing model flag functions still count as off", async () => {
  const { started, gates, seen, pending } = harness({ omitFlags: true });
  await tick();
  assert.deepEqual(started, ["thinking"]);
  gates.thinking.resolve(null);
  assert.deepEqual((await pending).chunks, ["Hello"]);
  assert.deepEqual(seen.haiku, [["original-model", false]]);
});

for (const [failures, expected] of [
  [["thinking", "sameModelRetry", "haiku55"], "haiku55 failed"],
  [["thinking", "sameModelRetry"], "sameModelRetry failed"],
  [["thinking"], "thinking failed"],
]) {
  test(`${expected} is reported first when ${failures.join(", ")} reject in that order`, async () => {
    const { gates, seen, pending } = harness();
    const rejected = assert.rejects(pending, { message: expected });
    await tick();
    for (const name of failures) {
      gates[name].reject(new Error(`${name} failed`));
      await tick();
    }
    for (const gate of Object.values(gates)) gate.resolve(false);
    await rejected;
    assert.equal(seen.streams, 0);
  });
}
