const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

function recordingRead(result) {
  const queries = [];
  return {
    queries,
    read: async (query) => {
      queries.push(query);
      return result;
    },
  };
}

function assertJoinedOnce(queries) {
  assert.equal(queries.length, 1);
  assert.equal(queries[0].relationLoadStrategy, "join");
}

test("an agent inbox joins the agent with its notification ids and returns the hydrated rows", async () => {
  const agent = recordingRead({ id: "agent-1", notificationsToAgent: [{ id: 21 }, { id: 22 }] });
  const rows = [{ id: 21 }, { id: 22 }];
  const { getStructuredInboxForAgent } = loadModule(
    "src/utils/controllers/notifications/getStructuredInboxForAgent.ts",
    {
      "./boardAccess": { notificationBoardAccessWhere: () => ({}) },
      "@/lib/prisma": { default: { agent: { findFirst: agent.read }, notification: { findMany: async () => rows } } },
      "@/utils/helperFunctions/helperFunctions": { getInboxTabs: (notifications) => ({ total: notifications.length }) },
      "@/utils/controllers/notifications/getAll": { notificationInboxInclude: () => ({ task: true }) },
    },
  );

  const result = await getStructuredInboxForAgent({ userId: 7, agentId: "agent-1" });

  assert.deepEqual(result, { ok: true, structuredData: { total: 2 }, notifications: rows });
  assertJoinedOnce(agent.queries);
  assert.deepEqual(agent.queries[0].where, { id: "agent-1", userId: 7, revokedAt: null });
});

function attachmentHarness(chatOwnerId) {
  const key = "ai-chat/attachments/chat-1/image.png";
  const fileSource = `https://files.example.test/${key}`;
  const attachment = recordingRead([{ fileSource, chatMessage: { session: { userId: chatOwnerId } } }]);
  const { getAccessibleAttachmentKey } = loadModule("src/utils/controllers/tasks/getAccessibleAttachmentKey.ts", {
    "@/lib/prisma": { default: { attachment: { findMany: attachment.read } } },
    "@/lib/storage/hypertasksS3": {
      parseHypertasksStorageKeyFromUrl: (url) => url.replace("https://files.example.test/", ""),
    },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: (userId) => ({ ownerId: userId }) },
    "@/utils/controllers/urls/extractUrlsFromContent": { extractUrlsFromContent: () => [] },
    "@/utils/controllers/pages/htmlCanvas": { decodeHtmlPayloadServer: (value) => value },
  });
  return { attachment, key, open: () => getAccessibleAttachmentKey(fileSource, 7) };
}

test("opening a chat attachment joins its owners and allows the chat owner", async () => {
  const { attachment, key, open } = attachmentHarness(7);

  assert.equal(await open(), key);
  assertJoinedOnce(attachment.queries);
});

test("opening another person's chat attachment is still refused", async () => {
  const { attachment, open } = attachmentHarness(8);

  assert.equal(await open(), null);
  assertJoinedOnce(attachment.queries);
});

test("ticket links join the description, comments and attachments and list every file", async () => {
  const file = (name, commentId = null) => ({
    fileSource: `https://files.example.test/${name}`,
    fileName: name,
    fileType: "image/png",
    commentId,
  });
  const task = recordingRead({
    description_: { content: "", attachments: [file("description.png")] },
    attachments: [file("task.png")],
    comments: [{ id: 5, text: "", attachments: [file("comment.png", 5)] }],
  });
  const fetchUrls = loadModule("src/utils/controllers/urls/fetchUrls.ts", {
    "@/lib/constants/TaskDetail": { descriptionContainerId: "-1" },
    "@/lib/prisma": { default: { url: { findMany: async () => [] }, task: { findUnique: task.read } } },
    "@/utils/controllers/projects/getAllIncludes": {},
    "@/utils/controllers/urls/extractUrlsFromContent": {
      extractUrlsFromContent: () => [],
      mergeUrls: (...groups) => groups.flat(),
    },
  }).default;

  const result = await fetchUrls("42", undefined, true);

  assert.equal(result.status, 200);
  assert.deepEqual(result.json.map(({ title }) => title), ["task.png", "description.png", "comment.png"]);
  assertJoinedOnce(task.queries);
  assert.deepEqual(task.queries[0].where, { id: 42 });
});

test("board hygiene joins the board with its columns, labels and views", async () => {
  const project = recordingRead({
    id: 15,
    section: [
      { id: 1, section_title: "Todo", isDone: null, wipLimit: 4 },
      { id: 2, section_title: "Done", isDone: true, wipLimit: null },
    ],
    labels: [],
    project_view: { allViews: [] },
  });
  const { getBoardHygiene } = loadModule("src/utils/controllers/projects/hygiene.ts", {
    "@/lib/prisma": {
      default: {
        project: { findFirst: project.read },
        $queryRaw: async () => [{ sectionId: 1, openTickets: 4, staleTickets: 1, untaggedOpenTickets: 3 }],
      },
    },
    "./getAllIncludes": { getProjectWhere: (userId) => ({ ownerId: userId }) },
  });

  const report = await getBoardHygiene(15, 7);

  assert.equal(report.untaggedOpenTickets, 3);
  assert.equal(report.columns.length, 1);
  assert.equal(report.columns[0].openTickets, 4);
  assertJoinedOnce(project.queries);
  assert.deepEqual(project.queries[0].where, { id: 15, status: "Normal", ownerId: 7 });
});

test("a status update joins the board with its team and respects the team's off switch", async () => {
  const aiProviderSettings = { statusUpdates: "off" };
  const project = recordingRead({ id: 15, team: { id: "team-1", aiProviderSettings } });
  const { generateStatusUpdateReport, StatusUpdatesDisabledError } = loadModule(
    "src/utils/controllers/reports/statusUpdate.ts",
    {
      ai: {},
      "@/lib/net/downloadWithoutBrotli": {},
      "@/app/api/ai/_lib/modelProvider": {},
      "@/app/api/ai/_lib/byokKeys": { getAiDefaultModelContext: async () => ({ haiku55Enabled: false }) },
      "@/lib/prisma": { default: { project: { findFirst: project.read } } },
      "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: (userId) => ({ ownerId: userId }) },
      "@/lib/velocity": { resolveVelocityRange: () => ({ key: "7d", label: "7d" }) },
      "@/lib/doneColumns": {},
      "@/utils/controllers/reports/reportService": {},
      "@/lib/systemModelLadder": {
        resolveSystemModel: (_job, settings) => (settings === aiProviderSettings ? null : { model: "m" }),
      },
      "@/utils/helperFunctions/escapeHtml": {},
    },
  );

  await assert.rejects(
    generateStatusUpdateReport({ projectId: 15, userId: 7, actingAgentId: null, teamScope: null }),
    StatusUpdatesDisabledError,
  );
  assertJoinedOnce(project.queries);
  assert.equal(project.queries[0].where.id, 15);
});

test("comment search joins each latest comment with its author", async () => {
  const comment = recordingRead({
    id: 9,
    taskId: 42,
    commentText: "Shipped",
    text: null,
    createdAt: new Date("2026-12-27T10:00:00.000Z"),
    creator: { displayName: "Anna", email: "anna@example.test" },
  });
  const stubs = {
    "@/lib/prisma": {
      default: {
        section: { findMany: async () => [] },
        comment: { groupBy: async () => [{ taskId: 42 }], findFirst: comment.read },
      },
    },
    "@/utils/controllers/turbopuffer/turbopufferHelper": { searchPreviewText: (text) => text },
  };
  const { parseSearchQuery } = loadModule("src/lib/search/operators.ts", stubs);
  const { rankedSearchWhere } = loadModule("src/lib/search/rankedWhere.ts", stubs);

  const result = await rankedSearchWhere(parseSearchQuery("type:comment", {}, false, true), [15], "Normal");

  assert.deepEqual(result.rankedIds, [42]);
  assert.equal(result.commentById.get(42).creatorName, "Anna");
  assert.equal(result.commentById.get(42).commentText, "Shipped");
  assertJoinedOnce(comment.queries);
  assert.equal(comment.queries[0].where.taskId, 42);
});

test("indexed comments join their ticket's board and drop rows that moved", async () => {
  const comment = recordingRead([
    { id: 1, taskId: 42, task: { projectId: 15 } },
    { id: 2, taskId: 43, task: { projectId: 16 } },
  ]);
  const { authorizeIndexedRows } = loadModule("src/lib/rag/authorizeIndexedRows.ts", {
    "@/lib/prisma": { default: { task: { findMany: async () => [] }, comment: { findMany: comment.read } } },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: (userId) => ({ ownerId: userId }) },
  });
  const current = { id: "1", taskId: 42, projectId: 15 };
  const moved = { id: "2", taskId: 43, projectId: 15 };

  const result = await authorizeIndexedRows([], [current, moved], { userId: 7, agentId: null, teamScope: ["team-1"] });

  assert.deepEqual(result, { taskRows: [], commentRows: [current] });
  assertJoinedOnce(comment.queries);
  assert.deepEqual(comment.queries[0].where.id, { in: [1, 2] });
});
