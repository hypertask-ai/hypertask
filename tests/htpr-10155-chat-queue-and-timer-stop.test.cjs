const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const { createSessionMessageQueue } = loadModule("src/lib/aiChat/sessionMessageQueue.ts", {});
const { createAiChatSend } = loadModule("src/hooks/MultiPages/AIChat/aiChatSend.ts", {
  "@/lib/agents/chatViewerState": { sidebarChatHeaders: () => ({}) },
  "@/lib/ai/settings/catalog": { settingsScopeFromPath: () => undefined },
  "@/lib/themePreferences": { normalizeThemePreference: () => "system" },
  "@/lib/clientCookies": { parseClientCookies: () => ({}) },
  "./aiChatStream": { consumeAiChatStream: async () => {} },
  "@/lib/errors/userError": { notifyError: () => {} },
  "@/lib/mcp/bearerAuth": { mcpAuthorizationHeaders: () => ({}) },
  "@/lib/aiChat/streamRefusal": { extractStreamRefusalMessage: async () => null },
  "@/lib/demo/guestBoardBuild": { isGuestBoardBuild: () => false },
  "@/lib/aiChat/transportRetry": { CHAT_TRANSPORT_RETRY_DELAYS_MS: [1000], ChatRequestRefusedError: class extends Error {}, shouldRetryChatTransport: () => false },
  "@/lib/aiModelOptions": { chatModelRequestFields: () => ({}) },
  "@/lib/ai/chipEvents": { signalAiChip: () => {} },
  "@/lib/ai/ticketRowsHistory": { historyContent: (item) => item.content },
  "@/models/model": {},
});
const { stopTimerOnAccessibleBoard } = loadModule("src/lib/timeEntryWriter.ts", {});

const flush = () => new Promise(setImmediate);

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
}

const queuedMessage = (id, content) => ({ id, assistantMessageId: `assistant-${id}`, content, html: `<p>${content}</p>`, files: [], attachments: [] });

function chatFixture({ queue, draft = "", typing = false, processAttachments = async () => [] }) {
  const state = { draft, clears: 0 };
  const drains = [];
  const context = {
    persistentQueue: queue,
    messageQueueRef: { current: [] },
    sendInFlightRef: { current: false },
    settleSendRef: { current: null },
    streamingRequestRef: { current: null },
    streamingSessionRef: { current: null },
    streamingAssistantMessageRef: { current: null },
    editor: {
      getText: () => state.draft,
      getHTML: () => `<p>${state.draft}</p>`,
      commands: { clearContent() { state.draft = ""; state.clears += 1; } },
    },
    fileUpload: {
      fileItems: [],
      clearFiles() { this.fileItems = []; },
      setFileItems(update) { this.fileItems = update(this.fileItems); },
    },
    isByokBlocked: false,
    isTyping: typing,
    processAttachments: (...args) => processAttachments(...args),
    waitForChatSession: async () => ({ id: "A", messages: [] }),
    getDisplayedSession: () => ({ id: "A" }),
    sessionsRef: { current: [] },
    sessionPagingEnabled: false,
    setQueuedMessages() {},
    setIsTyping() {},
    addMessageToSessionQuery() {},
    setAgentStatus() {},
    updateSessionTitle() {},
    queryClient: {},
    updateLastMessageInSessionCache() {},
    appendMessageToSessionCache() {},
    setCurrentStreamingSession() {},
    setAiChatBoardSessionMap() {},
    drainQueuedMessage: (sessionId) => { drains.push(sessionId); },
    handleSendMessageRef: { current: undefined },
    currentProject: { id: 15 },
    currentUser: { id: 985 },
    pathname: "/chat",
    surface: "chat",
    inViewObject: {},
    contextList: [],
    currentAiOption: { id: "model", model: "model", source: "openai" },
    isFullScreenChat: true,
    reloadTaskAfterChat: false,
    chatRoute: "/api/ai/chat/stream",
  };
  return {
    context,
    state,
    drains,
    send: (typingOverride = typing) => createAiChatSend({ ...context, isTyping: typingOverride }),
  };
}

test("a slow attachment preparation in one session never blocks another session", async () => {
  const queue = createSessionMessageQueue(985, memoryStorage(), () => {});
  let releaseSlowA;
  const slowA = new Promise((resolve) => { releaseSlowA = resolve; });
  const firstA = queue.enqueue("A", queuedMessage("a1", "slow A"), () => slowA);
  const firstB = queue.enqueue("B", queuedMessage("b1", "fast B"), async () => []);
  await flush();
  assert.deepEqual(queue.get("B").map((item) => item.content), ["fast B"]);
  assert.deepEqual(queue.get("A"), []);
  releaseSlowA([]);
  assert.deepEqual(await Promise.all([firstA, firstB]), [true, true]);
  assert.deepEqual(queue.get("A").map((item) => item.content), ["slow A"]);
  const secondA = await queue.enqueue("A", queuedMessage("a2", "second A"), async () => []);
  const secondB = await queue.enqueue("B", queuedMessage("b2", "second B"), async () => []);
  assert.deepEqual([secondA, secondB], [true, true]);
  assert.deepEqual(queue.get("A").map((item) => item.content), ["slow A", "second A"]);
  assert.deepEqual(queue.get("B").map((item) => item.content), ["fast B", "second B"]);
});

test("the composer clears on persist before the preparing guard releases", async () => {
  let fixture;
  let capture = false;
  let composerAtStore;
  let duplicate;
  const queue = createSessionMessageQueue(985, memoryStorage(), () => {
    if (!capture || !fixture) return;
    capture = false;
    composerAtStore = fixture.state.draft;
    duplicate = fixture.send(false).handleSendMessage();
  });
  queue.sessionId = "A";
  let releasePreparation;
  const preparation = new Promise((resolve) => { releasePreparation = resolve; });
  fixture = chatFixture({ queue, draft: "queued draft", typing: true, processAttachments: () => preparation });
  const first = fixture.send(true).handleSendMessage();
  capture = true;
  releasePreparation([]);
  assert.equal(await first, true);
  assert.equal(await duplicate, false);
  assert.equal(composerAtStore, "");
  assert.deepEqual(queue.get("A").map((item) => item.content), ["queued draft"]);
  assert.equal(fixture.state.draft, "");
});

test("a stream that finishes while attachments prepare drains the queue by itself", async () => {
  const queue = createSessionMessageQueue(985, memoryStorage(), () => {});
  queue.sessionId = "A";
  let releasePreparation;
  const preparation = new Promise((resolve) => { releasePreparation = resolve; });
  const fixture = chatFixture({ queue, draft: "late question", processAttachments: () => preparation });
  fixture.context.sendInFlightRef.current = true;
  const sending = fixture.send(false).handleSendMessage();
  fixture.context.sendInFlightRef.current = false;
  releasePreparation([]);
  assert.equal(await sending, true);
  await flush();
  assert.deepEqual(fixture.drains, ["A"]);
  assert.deepEqual(queue.get("A").map((item) => item.content), ["late question"]);

  const stillRunningQueue = createSessionMessageQueue(985, memoryStorage(), () => {});
  stillRunningQueue.sessionId = "A";
  let releaseStillRunning;
  const stillRunningPreparation = new Promise((resolve) => { releaseStillRunning = resolve; });
  const stillRunning = chatFixture({ queue: stillRunningQueue, draft: "still running", processAttachments: () => stillRunningPreparation });
  stillRunning.context.sendInFlightRef.current = true;
  const stillRunningSend = stillRunning.send(false).handleSendMessage();
  releaseStillRunning([]);
  assert.equal(await stillRunningSend, true);
  await flush();
  assert.deepEqual(stillRunning.drains, []);
});

test("stopping a paused timer writes and returns a cleared pausedAt", async () => {
  const now = new Date("2026-08-22T10:00:00.000Z");
  const pausedAt = new Date("2026-08-22T09:30:00.000Z");
  const runningEntry = {
    id: 3,
    taskId: 4329,
    userId: 6,
    startedAt: new Date("2026-08-22T09:00:00.000Z"),
    endedAt: null,
    pausedAt,
    note: null,
    createdAt: new Date("2026-08-22T09:00:00.000Z"),
  };
  const state = { updated: null };
  const tx = {
    task: { findFirst: async () => ({ id: 4329 }) },
    timeEntry: {
      findFirst: async () => runningEntry,
      updateMany: async ({ data }) => { state.updated = data; return { count: 1 }; },
    },
  };
  const client = { $transaction: async (operation, options) => { assert.equal(options.isolationLevel, "Serializable"); return operation(tx); } };
  const stopped = await stopTimerOnAccessibleBoard(client, 6, 4329, { teamId: { not: null } }, now);
  assert.deepEqual(state.updated, { endedAt: pausedAt, pausedAt: null });
  assert.equal(stopped.pausedAt, null);
  assert.equal(stopped.endedAt.getTime(), pausedAt.getTime());
});
