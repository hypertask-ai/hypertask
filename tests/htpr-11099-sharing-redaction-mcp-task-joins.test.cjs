const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const actor = { id: 7, email: "actor@example.test", displayName: "Actor", photoURL: null };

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

test("waiting activities join agent boards and hide only the private agent", async () => {
  const { queries, read } = recordingRead([
    { id: "secret", displayName: "Secret", photoURL: null, userId: 8, visibility: "PRIVATE", members: [{ projectId: 15 }] },
    { id: "shared", displayName: "Shared", photoURL: null, userId: 8, visibility: "TEAM", members: [{ projectId: 15 }] },
  ]);
  const { withPublicWaitingActivities } = loadModule("src/lib/tasks/redactWaitingActivities.ts", {
    "@/lib/prisma": { default: { agent: { findMany: read } } },
    "@/lib/tasks/waitingAgentPrivacy": loadModule("src/lib/tasks/waitingAgentPrivacy.ts"),
  });
  const waitingOn = (id, name) => ({
    activity: { type: "TaskWaitingOn", data: { waitingOnAgentId: id, waitingOnDisplayName: name } },
  });

  const [hidden, visible] = await withPublicWaitingActivities(
    [waitingOn("secret", "Secret"), waitingOn("shared", "Shared")],
    7,
    15,
  );

  assert.equal(hidden.activity.data.waitingOnAgentId, null);
  assert.notEqual(hidden.activity.data.waitingOnDisplayName, "Secret");
  assert.deepEqual(visible, waitingOn("shared", "Shared"));
  assertJoinedOnce(queries);
  assert.deepEqual(queries[0].where, { OR: [{ id: { in: ["secret", "shared"] } }] });
});

function sharingHarness(projectStatus) {
  const task = recordingRead({
    id: 42, ticketNumber: "HTPR-42", status: "Normal", projectId: 15, project: { status: projectStatus },
  });
  const { shareTaskWithLink } = loadModule("src/lib/tasks/taskSharing.ts", {
    "@/lib/prisma": {
      default: {
        task: { findFirst: task.read },
        taskSharing: { findFirst: async () => ({ id: "share-1", shareType: "View" }) },
      },
    },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: (userId) => ({ ownerId: userId }) },
  });
  return { queries: task.queries, share: () => shareTaskWithLink({ taskId: 42, currentUser: actor }) };
}

test("sharing a ticket joins its board and returns the live link", async () => {
  const { queries, share } = sharingHarness("Normal");

  const result = await share();

  assert.equal(result.status, 200);
  assert.equal(result.body.ticketNumber, "HTPR-42");
  assert.ok(result.body.link.endsWith("/share?id=share-1"));
  assertJoinedOnce(queries);
  assert.deepEqual(queries[0].where, { id: 42, project: { ownerId: 7 } });
});

test("sharing a ticket on an archived board is still refused", async () => {
  const { share } = sharingHarness("Archive");

  assert.equal((await share()).status, 403);
});

test("linking an upload joins the ticket description and returns the saved attachment", async () => {
  const task = recordingRead({ id: 42, projectId: 15, description_: { id: 9 } });
  const attachment = { id: 3, taskId: 42, descriptionId: 9, commentId: null };
  const tx = {
    $queryRaw: async () => [],
    task: { findFirst: task.read },
    attachment: { findFirst: async () => attachment },
  };
  const { linkTaskAttachment } = loadModule("src/lib/storage/linkTaskAttachment.ts", {
    "@/lib/prisma": { default: { $transaction: async (work) => work(tx) } },
    "@/lib/planLimits": { isPlanLimitsEnabled: async () => false, isPlanLimitReachedError: () => false },
    "@/lib/mcp/attachments/persistBatch": {},
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: (userId) => ({ writer: userId }) },
    "@/lib/storage/hypertasksS3": { getHypertasksStoragePublicUrl: (key) => `https://files.example.test/${key}` },
    "@/lib/storage/uploadTaskAttachmentToS3": { TASK_ATTACHMENT_PREFIX: "tasks/attachments" },
    "@/lib/media/heicPreview": {},
  });

  const linked = await linkTaskAttachment(42, 7, { userId: 7, key: "tasks/attachments/file.txt" });

  assert.deepEqual(linked, attachment);
  assertJoinedOnce(task.queries);
  assert.deepEqual(task.queries[0].where, { id: 42, project: { writer: 7 } });
});

test("ticket agent activities join each run's agent and keep private agents unnamed", async () => {
  const createdAt = new Date("2026-12-27T10:00:00.000Z");
  const activity = (id, visibility) => ({
    id, type: "THOUGHT", text: "Working", createdAt,
    run: { agent: { id: `agent-${id}`, displayName: "Builder", userId: 8, visibility, members: [{ projectId: 15 }] } },
  });
  const { queries, read } = recordingRead([activity("one", "TEAM"), activity("two", "PRIVATE")]);
  const { loadTaskAgentActivities } = loadModule("src/lib/mcp/tasks/relatedTaskContext.ts", {
    "@/lib/prisma": { default: { agentRunActivity: { findMany: read } } },
    "@/lib/mcp/tasks/mappers": {},
  });

  const [shared, hidden] = await loadTaskAgentActivities({ id: 42, projectId: 15 }, 7, { projectId: 15 });

  assert.deepEqual(shared, {
    id: "one", agentName: "Builder", type: "thought", text: "Working", createdAt: createdAt.toISOString(),
  });
  assert.notEqual(hidden.agentName, "Builder");
  assertJoinedOnce(queries);
  assert.deepEqual(queries[0].where, { run: { taskId: 42, task: { projectId: 15 } } });
  assert.equal(queries[0].take, 5);
});

function aliasHarness(status) {
  const alias = recordingRead({ task: { id: 42, status } });
  const { resolveTaskIdOnly } = loadModule("src/lib/mcp/tasks/resolveTask.ts", {
    "@/lib/prisma": {
      default: { task: { findFirst: async () => null }, taskNumberAlias: { findUnique: alias.read } },
    },
    "@/lib/api/refusal": { RefusalError: class RefusalError extends Error {} },
    "@/lib/auth/agentScope": { recordAgentBoardScopeMiss: () => undefined },
    "@/utils/controllers/projects/findPrefixAliasTasks": { findPrefixAliasTasks: async () => [] },
    "@/utils/controllers/projects/getAllIncludes": {},
  });
  return { queries: alias.queries, resolve: () => resolveTaskIdOnly({ project_id: 15, unique_index: 5 }) };
}

test("an old ticket number joins the ticket it now points to", async () => {
  const { queries, resolve } = aliasHarness("Normal");

  assert.equal(await resolve(), 42);
  assertJoinedOnce(queries);
  assert.deepEqual(queries[0].where, { projectId_uniqueIndex: { projectId: 15, uniqueIndex: 5 } });
});

test("an old number of a deleted ticket still resolves to nothing", async () => {
  const { resolve } = aliasHarness("Deleted");

  assert.equal(await resolve(), null);
});

test("updating a ticket joins the updated ticket it returns", async () => {
  const { queries, read } = recordingRead([{ id: 42, title: "Updated" }]);
  const broadcasts = [];
  const noChange = async () => undefined;
  const { persistTaskUpdates } = loadModule("src/lib/mcp/tasks/fields/persist.ts", {
    "@/lib/prisma": { default: { task: { findMany: read } } },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false },
    "@/lib/api/refusal": { refusalOf: () => null },
    "@/lib/api/errorMessage": { toErrorMessage: (error) => String(error) },
    "@/utils/controllers/projects/getAllIncludes": {},
    "@/lib/mcp/agents": { getMcpSessionAgentSummary: async () => undefined },
    "@/lib/mcp/tasks/mappers": {
      taskDetailInclude: () => ({ project: true }),
      mapTaskToDetail: ({ id, title }) => ({ id, title }),
    },
    "@/lib/mcp/tasks/broadcastTaskUpdates": { broadcastTaskUpdates: async (tasks) => broadcasts.push(tasks) },
    "@/lib/mcp/tasks/agentMutationFence": {},
    "@/lib/agents/activityAttribution": {},
    "@/lib/pullRequests/taskPullRequests": { PullRequestLinkError: class PullRequestLinkError extends Error {} },
    "./types": { UpdateTaskPersistenceError: class UpdateTaskPersistenceError extends Error {} },
    "./section": { updateTaskSection: noChange },
    "./status": { updateTaskStatus: noChange },
    "./text": { updateTaskText: noChange },
    "./dueDate": { updateTaskDueDate: noChange },
    "./priority": { updateTaskPriority: noChange },
    "./estimate": { updateTaskEstimate: noChange },
    "./labels": { updateTaskLabels: noChange },
    "./contract": { updateTaskContract: noChange },
    "./pullRequest": { updateTaskPullRequest: noChange },
    "./assignees": { updateTaskAssignees: noChange },
  });

  const response = await persistTaskUpdates(
    { ctx: { agentId: null, teamScope: null }, user: actor, requestBody: {}, hasDueDate: false },
    [{ id: 42, projectId: 15, sectionId: 101, status: "Normal" }],
  );

  assert.equal(response.success, true);
  assert.deepEqual(response.task, { id: 42, title: "Updated" });
  assert.equal(broadcasts.length, 1);
  assertJoinedOnce(queries);
  assert.deepEqual(queries[0].where, { id: { in: [42] } });
  assert.deepEqual(queries[0].include, { project: true });
});

test("removing agents joins assigned agents and matches them by name or id", async () => {
  const { queries, read } = recordingRead([
    { agentId: "agent-a", agent: { displayName: "Builder" } },
    { agentId: "agent-b", agent: { displayName: "Reviewer" } },
    { agentId: "agent-c", agent: { displayName: "Writer" } },
  ]);
  const { resolveRemovalAgentIds } = loadModule("src/lib/mcp/tasks/fields/removeAgents.ts", {
    "@/lib/prisma": { default: { assignees: { findMany: read } } },
    "@/lib/agents/visibility": { boardAgentVisibilityWhere: (userId) => ({ visibleTo: userId }) },
    "@/lib/api/refusal": {},
    "@/utils/controllers/assignees/assign": {},
    "@/lib/mcp/tasks/services": { resolveLabelIds: async () => [] },
    "./section": {},
    "@/utils/controllers/tasks/parentTaskAccess": {},
    "@/utils": {},
  });

  const agentIds = await resolveRemovalAgentIds(
    { removeAgentRefs: ["builder", "agent-b"], userObj: actor, requestBody: {} },
    { id: 42, projectId: 15, sectionId: 101, status: "Normal" },
  );

  assert.deepEqual(agentIds, ["agent-a", "agent-b"]);
  assertJoinedOnce(queries);
  assert.deepEqual(queries[0].where, { taskId: 42, agentId: { not: null }, agent: { visibleTo: 7 } });
});

test("deleting a chat joins its message attachments and removes their files", async () => {
  const { queries, read } = recordingRead({
    messages: [{ attachments: [{ id: 1, fileSource: "file-1" }] }, { attachments: [{ id: 2, fileSource: "file-2" }] }],
  });
  const deletedRows = [];
  const deletedSessions = [];
  const deletedFiles = [];
  const tx = {
    chatSession: { findFirst: read, deleteMany: async ({ where }) => deletedSessions.push(where) },
    attachment: { deleteMany: async ({ where }) => deletedRows.push(where) },
  };
  const { aiSessionDependencies } = loadModule("src/app/api/mcp/ai/sessions/_dependencies.ts", {
    "@/lib/prisma": { default: { $transaction: async (work) => work(tx) } },
    "@/lib/agents/chatContentScope": { chatContentScopeWhere: async () => ({}) },
    "@/lib/agents/chatContext": {},
    "@/lib/mcp/auth": {},
    "@/lib/mcp/agents/scopes": {},
    "@/lib/mcp/tasks/services": {},
    "@/utils/controllers/projects/getAllIncludes": {},
    "@/lib/storage/uploadTaskAttachmentToS3": {
      deleteTaskAttachmentFromS3: async (fileSource) => deletedFiles.push(fileSource),
    },
  });

  await aiSessionDependencies.remove({ user: actor, agentId: null, teamScope: null }, "chat-1");

  assert.deepEqual(deletedRows, [{ id: { in: [1, 2] } }]);
  assert.deepEqual(deletedSessions, [{ userId: 7, id: "chat-1" }]);
  assert.deepEqual(deletedFiles, ["file-1", "file-2"]);
  assertJoinedOnce(queries);
  assert.deepEqual(queries[0].where, { userId: 7, id: "chat-1" });
});
