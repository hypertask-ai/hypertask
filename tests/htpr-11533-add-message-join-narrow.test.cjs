const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

async function addMessage(attachments) {
  const updates = [];
  const creates = [];
  const tx = {
    $queryRaw: async () => [],
    chatSession: {
      update: async (args) => {
        updates.push(args);
        return { id: args.where.id };
      },
    },
    chatMessage: {
      create: async (args) => {
        creates.push(args);
        const { attachments: nested, ...data } = args.data;
        const message = { id: "message-1", ...data };
        return args.include?.attachments ? { ...message, attachments: nested.create } : message;
      },
    },
  };
  const { POST } = loadModule("src/app/api/ai-chat/add-message/route.ts", {
    "next/headers": { cookies: async () => ({ get: () => undefined }) },
    "@/lib/prisma": {
      default: {
        chatSession: { findFirst: async () => ({ id: "session-1", agentId: "agent-1" }) },
        $transaction: async (run) => run(tx),
      },
    },
    "@/lib/agents/chatContentScope": { chatAudienceWhere: () => ({}) },
    "@/lib/agents/chatAccess": { loadSidebarChatRequest: async () => ({ ok: true }) },
    "@/lib/api/rateLimit": { checkRestRateLimit: async () => null },
    "@/lib/auth/currentUser": { loadCurrentUser: async () => ({ userId: 6, user: { id: 6 } }) },
    "@/lib/aiChat/queuedMessageOrder": { resolveQueuedMessageCreatedAt: async () => undefined },
    "@/lib/storage/uploadTaskAttachmentToS3": {
      getHypertasksObjectSize: async () => 5,
      resolveOwnAiChatAttachmentKey: () => "own-key",
      uploadAiChatAttachmentToS3: async () => assert.fail("a hosted file is not uploaded again"),
    },
    "@/utils/edgeHelpers": { isValidUser: () => ({ isValid: false }) },
    "@/utils/controllers/comments/linkifyTicketRefs": { linkifyTicketRefs: async (content) => content },
  });
  const response = await POST(new Request("https://app.hypertask.ai/api/ai-chat/add-message", {
    method: "POST",
    body: JSON.stringify({ sessionId: "session-1", message: { role: "human", content: "Hello", attachments } }),
  }));
  assert.equal(response.status, 200);
  return { updates, creates, body: await response.json() };
}

function assertNarrowSessionUpdate(updates) {
  assert.equal(updates.length, 1);
  assert.deepEqual(updates[0].where, { id: "session-1" });
  assert.deepEqual(Object.keys(updates[0].data), ["updatedAt"]);
  assert.deepEqual(updates[0].select, { id: true });
}

const savedMessage = {
  id: "message-1", sessionId: "session-1", content: "Hello", role: "human",
  isDelivered: true, authorUserId: 6, authorAgentId: null,
};

test("a message with an attachment joins the attachment read and narrows the session update", async () => {
  const { updates, creates, body } = await addMessage([
    { fileName: "a.txt", mimeType: "text/plain", url: "https://files.example/a.txt" },
  ]);
  assertNarrowSessionUpdate(updates);
  assert.equal(creates.length, 1);
  assert.deepEqual(creates[0].include, { attachments: true });
  assert.equal(creates[0].relationLoadStrategy, "join");
  assert.deepEqual(body, {
    message: {
      ...savedMessage,
      attachments: [
        { fileType: "text/plain", fileSource: "https://files.example/a.txt", fileName: "a.txt", fileSize: "5" },
      ],
    },
  });
});

test("a message without attachments narrows the session update and returns an empty list", async () => {
  const { updates, creates, body } = await addMessage(undefined);
  assertNarrowSessionUpdate(updates);
  assert.equal(creates.length, 1);
  assert.equal("include" in creates[0], false);
  assert.equal("relationLoadStrategy" in creates[0], false);
  assert.deepEqual(body, { message: { ...savedMessage, attachments: [] } });
});
