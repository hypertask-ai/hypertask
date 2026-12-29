const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const flush = async () => { for (let turn = 0; turn < 20; turn++) await new Promise(setImmediate); };

function gates() {
  const started = [];
  const deferred = new Map();
  const gate = (name) => {
    if (!deferred.has(name)) deferred.set(name, Promise.withResolvers());
    return deferred.get(name);
  };
  const wait = (name) => { started.push(name); return gate(name).promise; };
  return { started, gate, wait };
}

const inline = (text) => `data:text/plain;base64,${Buffer.from(text).toString("base64")}`;
const attachments = [
  { fileName: "own.png", mimeType: "image/png", url: "https://files.example/own.png" },
  { fileName: "sourceless.txt" },
  { url: inline("first") },
  { fileName: "second.txt", fileSource: inline("second!") },
];

function addMessageRoute() {
  const g = gates();
  const creates = [];
  const tx = {
    $queryRaw: async () => [],
    chatSession: { update: async () => ({}) },
    chatMessage: {
      create: async (args) => { creates.push(args.data); return { id: "message-1" }; },
    },
  };
  const { POST } = loadModule("src/app/api/ai-chat/add-message/route.ts", {
    "next/headers": { cookies: async () => ({ get: () => undefined }) },
    "@/lib/prisma": { default: {
      chatSession: { findFirst: () => g.wait("session") },
      $transaction: async (run) => run(tx),
    } },
    "@/lib/agents/chatContentScope": { chatAudienceWhere: () => ({}) },
    "@/lib/agents/chatAccess": { loadSidebarChatRequest: () => g.wait("sidebar") },
    "@/lib/api/rateLimit": { checkRestRateLimit: async () => null },
    "@/lib/auth/currentUser": { loadCurrentUser: async () => ({ userId: 6, user: { id: 6 } }) },
    "@/lib/aiChat/queuedMessageOrder": { resolveQueuedMessageCreatedAt: async () => undefined },
    "@/lib/storage/uploadTaskAttachmentToS3": {
      resolveOwnAiChatAttachmentKey: (source) => source.startsWith("https://") ? "own-key" : null,
      getHypertasksObjectSize: () => g.wait("size"),
      uploadAiChatAttachmentToS3: (buffer) => g.wait(`upload:${buffer}`),
    },
    "@/utils/edgeHelpers": { isValidUser: () => ({ isValid: false }) },
    "@/utils/controllers/comments/linkifyTicketRefs": { linkifyTicketRefs: () => g.wait("linkify") },
  });
  const send = () => POST(new NextRequest("https://fixture.invalid/api/ai-chat/add-message", {
    method: "POST", body: JSON.stringify({ sessionId: "session-1", message: { role: "assistant", content: "plain", attachments } }),
  }));
  const allow = () => {
    g.gate("sidebar").resolve({ ok: true });
    g.gate("session").resolve({ id: "session-1", agentId: "agent-1" });
  };
  return { ...g, creates, send, allow };
}

const work = ["size", "upload:first", "upload:second!", "linkify"];

test("attachments and ticket links overlap and keep the attachment order", async () => {
  const f = addMessageRoute();
  const pending = f.send();
  await flush();
  assert.deepEqual(f.started, ["sidebar", "session"]);
  f.allow();
  await flush();
  assert.deepEqual(f.started.slice(2), work);
  assert.deepEqual(f.creates, []);
  f.gate("linkify").resolve("linked");
  f.gate("upload:second!").resolve("stored-second");
  await flush();
  f.gate("upload:first").resolve("stored-first");
  await flush();
  assert.deepEqual(f.creates, []);
  f.gate("size").resolve(9);
  assert.equal((await pending).status, 200);
  assert.equal(f.creates[0].content, "linked");
  const saved = f.creates[0].attachments.create;
  assert.match(saved[1].fileName, /^chat-attachment-\d+-2$/);
  assert.deepEqual(saved.map(({ fileSource, fileSize }) => [fileSource, fileSize]), [
    ["https://files.example/own.png", "9"],
    ["stored-first", "5"],
    ["stored-second", "7"],
  ]);
});

test("a failed upload refuses the message and a failed link lookup saves plain text", async (t) => {
  t.mock.method(console, "error", () => {});
  for (const uploadFails of [true, false]) {
    const f = addMessageRoute();
    f.allow();
    const pending = f.send();
    await flush();
    f.gate("linkify").reject(new Error("links down"));
    f.gate("size").resolve(9);
    f.gate("upload:first").resolve("stored-first");
    if (uploadFails) f.gate("upload:second!").reject(new Error("storage down"));
    else f.gate("upload:second!").resolve("stored-second");
    assert.equal((await pending).status, uploadFails ? 500 : 200);
    assert.deepEqual(f.creates.map(({ content }) => content), uploadFails ? [] : ["plain"]);
  }
});

for (const [label, sidebar, session, status] of [
  ["sidebar", { ok: false, error: "Refused", status: 403 }, null, 403],
  ["session", { ok: true }, null, 404],
]) {
  test(`a denied ${label} starts no upload and no ticket link lookup`, async () => {
    const f = addMessageRoute();
    f.gate("sidebar").resolve(sidebar);
    f.gate("session").resolve(session);
    assert.equal((await f.send()).status, status);
    assert.deepEqual(f.started, ["sidebar", "session"]);
    assert.deepEqual(f.creates, []);
  });
}

test("files with one name uploaded in the same millisecond get their own keys", async (t) => {
  t.mock.method(Date, "now", () => 1000);
  const { uploadAiChatAttachmentToS3 } = loadModule("src/lib/storage/uploadTaskAttachmentToS3.ts", {
    "@/lib/storage/hypertasksS3": {
      getHypertasksS3Client: () => ({ upload: () => ({ promise: async () => ({}) }) }),
      getHypertasksStoragePublicUrl: (key) => key,
    },
  });
  const upload = () => uploadAiChatAttachmentToS3(Buffer.from("x"), "image.png", "image/png", "session-1");
  const keys = await Promise.all([upload(), upload()]);
  assert.notEqual(keys[0], keys[1]);
  for (const key of keys) assert.match(key, /^ai-chat\/attachments\/session-1\/1000_[\w-]+_image\.png$/);
});

function agentChatRoute() {
  const g = gates();
  const tx = {
    $queryRaw: async () => [{ heartbeatAt: new Date() }],
    agentWebhookSubscription: { findUnique: async () => ({ active: true, events: ["chat.message"] }) },
    chatSession: { update: async () => ({}) },
    chatMessage: { create: async ({ data }) => ({ id: "message-1", createdAt: new Date(0), ...data }) },
    chatSessionParticipant: { updateMany: async () => ({ count: 1 }) },
  };
  const { POST } = loadModule("src/app/api/agent-chat/[sessionId]/messages/route.ts", {
    "@/lib/prisma": { default: {
      user: { findUnique: async () => ({ displayName: "Owner" }) },
      $transaction: async (run) => { const result = await run(tx); await g.wait("commit"); return result; },
    } },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/lib/auth/agentTeamScope": {},
    "@/lib/agents/chatAccess": {
      sidebarChatProjectId: () => undefined,
      ensureChatParticipant: async () => null,
      loadUserAgentChatSession: async () => ({ ok: true, agentId: "agent-1", session: { id: "session-1", agent: { runtimeType: "EXTERNAL" } } }),
    },
    "@/lib/agents/chatBrief": { buildAgentChatBrief: async () => null },
    "@/lib/agents/chatBroadcast": { broadcastChatSession: () => g.wait("broadcast") },
    "@/lib/agentWebhooks/outbox": { persistAgentRunTriggerWebhooks: async () => ["delivery-1"], publishAgentWebhookDeliveries: () => g.wait("publish") },
    "@/utils/controllers/projects/getAllIncludes": {},
  });
  const send = () => POST(new NextRequest("https://fixture.invalid/api/agent-chat/session-1/messages", {
    method: "POST", body: JSON.stringify({ text: "hello" }),
  }), { params: Promise.resolve({ sessionId: "session-1" }) });
  return { ...g, send };
}

for (const failing of [null, "publish", "broadcast"]) {
  test(`message notifications overlap after commit, failing: ${failing}`, async (t) => {
    t.mock.method(console, "error", () => {});
    const f = agentChatRoute();
    const pending = f.send();
    await flush();
    assert.deepEqual(f.started, ["commit"]);
    f.gate("commit").resolve();
    await flush();
    assert.deepEqual(f.started, ["commit", "publish", "broadcast"]);
    for (const name of ["publish", "broadcast"]) name === failing ? f.gate(name).reject(new Error(name)) : f.gate(name).resolve();
    assert.equal((await pending).status, failing ? 500 : 200);
  });
}
