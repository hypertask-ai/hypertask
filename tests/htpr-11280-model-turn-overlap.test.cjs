const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const PRE_TURN = ["name", "settings", "team-settings", "task-context", "prompt-cache"];
const flush = () => new Promise((resolve) => setImmediate(resolve));

function deferred() {
  let resolve, reject;
  const promise = new Promise((onResolve, onReject) => { resolve = onResolve; reject = onReject; });
  return { promise, resolve, reject };
}

function gatesFor(names) {
  const gates = Object.fromEntries(names.map((name) => [name, deferred()]));
  const replies = Object.fromEntries(names.map((name) => [name, () => gates[name].promise]));
  return { gates, replies };
}

function turn(replies = {}) {
  const started = [], sent = [], finished = [], titleWrites = [];
  const run = async (name, fallback) => {
    started.push(name);
    return replies[name] ? replies[name]() : fallback;
  };
  const { runModelTurn } = loadModule("src/lib/ai/chatStream/modelTurn.ts", {
    "./ticketGroups": { hydrateTicketGroups: (groups) => run("hydrate", groups) },
    "@/lib/ai/tools/showTicketRows": { TICKET_ROWS_PROMPT: "rows" },
    "@/lib/ai/prompts/registry": { renderPrompt: () => "" },
    "@/lib/prisma": { default: { chatSession: { updateMany: async (query) => {
      titleWrites.push(query);
      return run("title-write", { count: 1 });
    } } } },
    "@/lib/flags": stubFlags({
      "htpr-7622-ai-settings": () => run("settings", false),
      "htpr-7769-ai-team-settings": () => run("team-settings", false),
      "htpr-9282-team-settings-chat": () => run("team-area", false),
    }),
    "@/app/api/ai/_lib/currentTaskContext": { loadCurrentTaskContext: () => run("task-context", "") },
    "@/app/api/ai/chat/stream/streamLease": {},
    "@/app/api/ai/_lib/heartbeatExecution": {},
    "@/app/api/ai/chat/stream/persistAssistantMessage": { persistAssistantMessage: () => run("persist", true) },
    "@/utils/controllers/comments/linkifyTicketRefs": { linkifyTicketRefs: async (value) => value },
    "@/lib/ai/chatStream/prompt": { LEAN_AGENT_SYSTEM_PROMPT: "prompt" },
    "@/app/api/ai/_lib/modelProvider": {
      configureAiModelUsage: () => { started.push("configure"); },
      aiPromptCachingEnabled: () => run("prompt-cache", false),
    },
    "@/lib/ai/chatStream/content": { createImageAwareUserContent: () => run("content", "question") },
    "@/lib/ai/tools/metadata": { writeToolNames: new Set() },
    "@/lib/ai/chatStream/title": { generateConversationTitle: () => run("title", "Generated") },
    "@/lib/ai/tools": { buildTools: (_user, _body, _send, _record, { ticketRows }) => {
      ticketRows.setGroups({ version: 1, groups: [{ taskIds: [1] }] });
      return {};
    } },
    "@/lib/ai/skillOffers/offer": { maybeOfferRepeatedInstruction: async () => null },
    "./modelReply": { generateModelReply: async () => ({ chunks: ["Reply"], ticketRowsAllowed: true }) },
    "./chatNames": { nameChatFromFirstMessage: () => run("name", "First message") },
  });
  const state = {
    body: { session_id: "s", assistant_message_id: "m" }, dbUser: { id: 985 },
    selected: { model: "test-model" }, firstTurn: true, requestMessage: "question",
    userMessagePersisted: true, gatewayTags: {}, streamLease: {}, providerAbort: new AbortController(),
    finish: (status, payload) => { finished.push([status, payload]); },
    send: (event, data) => { sent.push([event, data]); },
  };
  return {
    started, sent, finished, titleWrites,
    start: () => runModelTurn(state, { settings_context: { section: "members" } }, {}),
  };
}

test("all five setup lookups start before any resolves", async () => {
  const { gates, replies } = gatesFor(PRE_TURN);
  const h = turn(replies);
  const running = h.start();
  await flush();
  assert.deepEqual(h.started, ["configure", ...PRE_TURN]);
  gates.name.resolve("First message");
  gates.settings.resolve(false);
  gates["team-settings"].resolve(false);
  gates["task-context"].resolve("");
  await flush();
  assert.equal(h.started.includes("content"), false);
  gates["prompt-cache"].resolve(false);
  await running;
  assert.equal(h.started.includes("team-area"), false);
  assert.equal(h.finished[0][0], "complete");
});

test("the team settings area flag is read once settings chat is on", async () => {
  const h = turn({ settings: async () => true });
  await h.start();
  assert.equal(h.started.filter((name) => name === "team-area").length, 1);
});

test("the chat name failure surfaces ahead of later setup failures", async () => {
  const { gates, replies } = gatesFor(PRE_TURN);
  const h = turn(replies);
  const rejected = assert.rejects(h.start(), /name failed/);
  await flush();
  for (const name of [...PRE_TURN].reverse()) {
    gates[name].reject(new Error(`${name} failed`));
    await flush();
  }
  await rejected;
  assert.equal(h.started.includes("content"), false);
});

for (const last of ["title", "hydrate"]) {
  test(`title and ticket rows overlap and the turn waits for ${last}`, async () => {
    const { gates, replies } = gatesFor(["title", "hydrate"]);
    const values = { title: "Generated", hydrate: [{ tasks: [{ id: 1 }] }] };
    const h = turn(replies);
    const running = h.start();
    await flush();
    assert.deepEqual(h.started.slice(-3), ["persist", "title", "hydrate"]);
    const first = last === "title" ? "hydrate" : "title";
    gates[first].resolve(values[first]);
    await flush();
    assert.deepEqual(h.finished, []);
    gates[last].resolve(values[last]);
    await running;
    assert.deepEqual(h.sent, [["title", { content: "Generated" }]]);
    assert.deepEqual(h.titleWrites, [{
      where: { id: "s", userId: 985, title: "First message" }, data: { title: "Generated" },
    }]);
    assert.deepEqual(h.finished, [["complete", {
      user_message_persisted: true, assistant_persisted: true, ticketGroups: values.hydrate,
    }]]);
  });
}

test("a title generation failure still rejects the turn", async () => {
  const h = turn({ title: async () => { throw new Error("title failed"); } });
  await assert.rejects(h.start(), /title failed/);
  assert.deepEqual(h.finished, []);
});

test("title write and ticket row failures are logged and the turn completes", async (context) => {
  const logged = [];
  context.mock.method(console, "error", (message) => { logged.push(message); });
  const h = turn({
    "title-write": async () => { throw new Error("write failed"); },
    hydrate: async () => { throw new Error("hydrate failed"); },
  });
  await h.start();
  assert.deepEqual(logged.sort(), [
    "[ai/chat/stream] ticket row hydration failed",
    "[ai/chat/stream] title persistence failed after reply persistence",
  ]);
  assert.equal(h.finished[0][0], "complete");
  assert.equal(Object.hasOwn(h.finished[0][1], "ticketGroups"), false);
});
