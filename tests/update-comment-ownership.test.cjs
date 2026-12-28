const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { stubModule: registerStub, reloadModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
const modulePath = (relativePath) => path.join(root, relativePath);
const cleanup = { after: (fn) => test.after(fn) };
const stubModule = (relativePath, exports) => registerStub(cleanup, relativePath, exports);

function loadService(storedComment) {
  const calls = {
    lookup: [],
    transactions: 0,
    commentUpdates: [],
    attachmentDeletes: [],
    attachmentCreates: [],
    attachmentLookups: [],
    attachmentUpdates: [],
    invalidations: [],
  };
  const existingAttachments = [
    {
      id: 10,
      fileSource: "https://files.test/keep.png",
      fileType: "image/png",
      fileName: "old-keep.png",
      fileSize: "10",
    },
    {
      id: 11,
      fileSource: "https://files.test/remove.png",
      fileType: "image/png",
      fileName: "remove.png",
      fileSize: "20",
    },
  ];
  const tx = {
    attachment: {
      findMany: async (args) => {
        calls.attachmentLookups.push(args);
        return args.where?.commentId === 44 ? existingAttachments : [];
      },
      deleteMany: async (args) => calls.attachmentDeletes.push(args),
      createMany: async (args) => calls.attachmentCreates.push(args),
      update: async (args) => calls.attachmentUpdates.push(args),
    },
    comment: {
      update: async (args) => {
        calls.commentUpdates.push(args);
        return {
          id: 44,
          taskId: 91,
          text: args.data.text,
          creatorId: storedComment?.creatorId ?? null,
          agentId: storedComment?.agentId ?? null,
          seen: [6],
          attachments: [],
          ...(args.include?.creator && storedComment?.creator
            ? { creator: storedComment.creator }
            : {}),
          ...(args.include?.agent && storedComment?.agent
            ? { agent: storedComment.agent }
            : {}),
        };
      },
    },
  };
  const prisma = {
    comment: {
      findFirst: async (args) => {
        calls.lookup.push(args);
        assert.equal(args.select.text, true);
        return storedComment;
      },
    },
    $transaction: async (run) => {
      calls.transactions += 1;
      return run(tx);
    },
  };

  for (const relativePath of [
    "src/utils/controllers/comments/updateCommentService.ts",
    "src/lib/prisma.ts",
    "src/utils/controllers/turbopuffer/turbopufferHelper.ts",
    "src/utils/controllers/queues/generateSummary.ts",
    "src/utils/controllers/comments/scheduleCommentSummary.ts",
    "src/utils/controllers/comments/processMentions.ts",
    "src/utils/controllers/comments/readReceipts.ts",
    "src/lib/ai/hyperAiConfirmation.ts",
  ]) {
    reloadModule(relativePath);
  }

  stubModule("src/lib/storage/verifyTaskAttachmentLinks.ts", { verifyTaskAttachmentLinks: async () => new Map() });
  stubModule("src/lib/prisma.ts", { default: prisma });
  stubModule("src/utils/controllers/turbopuffer/turbopufferHelper.ts", {
    upsertCommentToTurbopuffer: () => {},
  });
  stubModule("src/utils/controllers/queues/generateSummary.ts", {
    default: async () => {},
  });
  stubModule("src/utils/controllers/comments/scheduleCommentSummary.ts", {
    default: async () => {},
  });
  stubModule("src/utils/controllers/comments/processMentions.ts", {
    processMentionsFromCommentText: async () => {},
  });
  stubModule("src/utils/controllers/comments/readReceipts.ts", {
    omitCommentSeen: ({ seen: _seen, ...comment }) => comment,
  });
  stubModule("src/lib/ai/hyperAiConfirmation.ts", {
    invalidateHyperAiCommentOrigin: async (commentId) =>
      calls.invalidations.push(commentId),
  });
  const jiti = require("jiti")(
    path.join(root, `tests/update-comment-ownership-${Date.now()}-${Math.random()}.cjs`),
    {
      interopDefault: true,
      alias: { "@": path.join(root, "src") },
      cache: false,
    },
  );
  const loaded = jiti(modulePath("src/utils/controllers/comments/updateCommentService.ts"));
  return { updateCommentService: loaded.updateCommentService, calls };
}

test("a user cannot update a comment they do not own", async () => {
  const { updateCommentService, calls } = loadService(null);

  await assert.rejects(
    updateCommentService({ commentId: 44, text: "changed", userId: 6 }),
    /not owned by user/,
  );
  assert.deepEqual(calls.lookup[0].where, { id: 44, creatorId: 6, task: { project: {
    OR: [{ ownerId: 6 }, { members: { some: { userId: 6, agentId: null } } }],
  } } });
  assert.equal(calls.transactions, 0);
  assert.deepEqual(calls.invalidations, []);
});

test("editing an agent comment preserves its creator and agent attribution", async () => {
  const creator = {
    id: 6,
    email: "valentin@example.test",
    displayName: "Valentin Yeo",
  };
  const agent = {
    id: "agent-1",
    userId: 6,
    displayName: "QA Agent",
    photoURL: "https://files.test/qa-agent.png",
    createdAt: "2026-09-02T19:00:00.000Z",
    revokedAt: null,
    runtimeType: "EXTERNAL",
    heartbeatAt: null,
    permissions: {},
  };
  const { updateCommentService, calls } = loadService({
    id: 44,
    taskId: 91,
    text: "original",
    creatorId: creator.id,
    creator,
    agentId: agent.id,
    agent,
    task: { projectId: 15 },
  });

  const updated = await updateCommentService({
    commentId: 44,
    text: "edited by the owner",
    userId: creator.id,
  });

  assert.equal(updated.creatorId, creator.id);
  assert.deepEqual(updated.creator, creator);
  assert.equal(updated.agentId, agent.id);
  assert.deepEqual(updated.agent, agent);
  assert.deepEqual(calls.commentUpdates[0].data, {
    text: "<p>edited by the owner</p>",
    summary: null,
    editedAt: calls.commentUpdates[0].data.editedAt,
    editedByUserId: creator.id,
    editedByAgentId: null,
  });
  assert.ok(calls.commentUpdates[0].data.editedAt instanceof Date);
  assert.ok(calls.commentUpdates[0].include.agent);
});

test("an owner updates text and attachments in one transaction", async () => {
  const { updateCommentService, calls } = loadService({
    id: 44,
    taskId: 91,
    text: "original",
    task: { projectId: 15 },
  });

  const updated = await updateCommentService({
    commentId: 44,
    text: "<p>line one</p><ul><li>line two</li></ul>",
    userId: 6,
    replaceAttachments: true,
    attachments: [
      {
        fileType: "image/png",
        fileSource: "https://files.test/keep.png",
        fileName: "keep.png",
        fileSize: "12",
      },
      {
        id: 999,
        taskId: 999,
        commentId: 999,
        fileType: "application/pdf",
        fileSource: "https://files.test/new.pdf",
        fileName: "new.pdf",
        fileSize: "34",
      },
      {
        fileType: "application/pdf",
        fileSource: "https://files.test/new.pdf",
        fileName: "duplicate-new.pdf",
        fileSize: "34",
      },
    ],
  });

  assert.equal(calls.transactions, 1);
  assert.deepEqual(calls.attachmentLookups[0].where, { commentId: 44 });
  assert.deepEqual(calls.invalidations, [44]);
  assert.deepEqual(calls.attachmentDeletes[0], { where: { id: { in: [11] } } });
  assert.deepEqual(calls.attachmentUpdates, [
    {
      where: { id: 10 },
      data: {
        fileType: "image/png",
        fileName: "keep.png",
        fileSize: "12",
      },
    },
  ]);
  assert.equal(calls.attachmentCreates[0].data.length, 1);
  assert.equal(calls.attachmentCreates[0].data[0].fileSource, "https://files.test/new.pdf");
  assert.equal(calls.attachmentCreates[0].data[0].taskId, 91);
  assert.equal(calls.attachmentCreates[0].data[0].commentId, 44);
  assert.equal(calls.attachmentCreates[0].data[0].id, undefined);
  assert.equal(calls.commentUpdates[0].data.text, "<p>line one</p><ul><li><p>line two</p></li></ul>");
  assert.equal("seen" in updated, false);
});

test("an incomplete attachment list does not delete stored files", async () => {
  const { updateCommentService, calls } = loadService({
    id: 44,
    taskId: 91,
    text: "original",
    task: { projectId: 15 },
  });

  await updateCommentService({
    commentId: 44,
    text: "changed text",
    userId: 6,
    attachments: [
      {
        fileType: "image/png",
        fileSource: "https://files.test/keep.png",
        fileName: "keep.png",
      },
    ],
  });

  assert.deepEqual(calls.attachmentDeletes, []);
  assert.deepEqual(calls.attachmentCreates, []);
  assert.equal(calls.commentUpdates.length, 1);
});
