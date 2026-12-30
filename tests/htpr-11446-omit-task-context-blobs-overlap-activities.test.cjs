const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const created = new Date("2026-12-30T09:00:00.000Z");
const settle = () => new Promise((resolve) => setImmediate(resolve));
const include = { labels: true };
const taskRow = { id: 42, title: "Ticket", description: "Body", pullRequests: [] };
const mappedTask = {
  id: 42,
  ticketNumber: "TST-42",
  title: "Ticket",
  description: "Body",
  section: "Todo",
  labels: [],
  assignees: [],
  priority: null,
  dueDate: null,
  savedContent: [],
  parent_task: null,
  sub_tasks: [{ id: 50 }],
};
const relation = {
  sourceTaskId: 42,
  targetTaskId: 43,
  relationType: "RELATED",
  sourceTask: { id: 42 },
  targetTask: { id: 43 },
};

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function fixture(relatedTaskContext) {
  const taskQueries = [];
  const prisma = {
    task: { findFirst: async (query) => { taskQueries.push(query); return taskRow; } },
    taskRelations: { findMany: async () => [relation] },
    comment: {
      count: async () => 1,
      findMany: async (query) => query.select.creator
        ? [{ id: 55, text: "Ready", createdAt: created, agentDisplayName: null, creator: { displayName: "Owner" }, agent: null }]
        : [],
    },
  };
  const stubs = {
    "@prisma/client": { Prisma: { DbNull: Symbol("DbNull") } },
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: (userId) => ({ ownerId: userId }) },
    "@/lib/mcp/tasks/resolveTask": {
      findTaskByIdentifier: async () => ({ id: 42, projectId: 15 }),
      findReusedKeyCollisions: async () => [],
      taskIdentifierErrorResponse: () => null,
    },
    "@/lib/mcp/tasks/relatedTaskContext": { relatedTaskContextSelect: () => ({ id: true }), ...relatedTaskContext },
    "@/lib/mcp/tasks/mappers": { taskMcpGetInclude: () => include, mapTaskToMcpGetResponse: () => mappedTask },
    "@/lib/mcp/agents": { mcpVisibleAgentSelect: () => ({ id: true }), mapVisibleMcpAgent: () => null },
    "@/lib/agents/publicAgent": { resolvePublicAgentDisplayName: () => null },
    "@/lib/mcp/tasks/extractPrLinks": { extractPrLinks: () => [] },
  };
  return { stubs, taskQueries };
}

function assertBlobOmitted(taskQueries) {
  assert.equal(taskQueries.length, 1);
  assert.deepEqual(taskQueries[0].omit, { descriptionJson: true });
  assert.equal(taskQueries[0].include.labels, true);
  assert.equal(taskQueries[0].relationLoadStrategy, "join");
}

test("the AI task context omits the description blob and overlaps related and activity reads", async () => {
  const related = deferred();
  const activities = deferred();
  const started = [];
  const activityCalls = [];
  const { stubs, taskQueries } = fixture({
    mapRelatedTaskContext: () => { started.push("related"); return related.promise; },
    loadTaskAgentActivities: (...args) => { started.push("activities"); activityCalls.push(args); return activities.promise; },
  });
  const { createTaskContextTool } = loadModule("src/lib/ai/tools/taskContext.ts", {
    ...stubs,
    ai: { tool: (definition) => definition },
    "@/lib/ai/tools/execution": { withToolErrors: (execute) => execute },
    "@/lib/ai/tools/helpers": {
      mapTaskToMcpGetResponse: () => mappedTask,
      sanitizeForJson: (value) => value,
      stripInlineDataUris: (text) => `clean:${text}`,
    },
  });
  const tool = createTaskContextTool({ sendStatus: () => undefined, user: { id: 6 } }).hypertask_task_context;

  const pending = tool.execute({ task_id: 42, project_id: 15, summary: false });
  await settle();
  assert.deepEqual([...started].sort(), ["activities", "related"]);

  activities.resolve([{ id: "main", text: "Main work" }]);
  related.resolve({ id: 43, agentActivities: [{ id: "other", text: "Related work" }] });
  const result = await pending;

  assertBlobOmitted(taskQueries);
  assert.deepEqual(activityCalls, [
    [{ id: 42, projectId: 15 }, 6, { status: { not: "Deleted" }, project: { ownerId: 6 } }, true],
  ]);
  assert.deepEqual(result, {
    success: true,
    task: {
      id: 42,
      ticketNumber: "TST-42",
      title: "Ticket",
      description: "Body",
      section: "Todo",
      labels: [],
      assignees: [],
      priority: null,
      dueDate: null,
    },
    parent: null,
    subtasks: [{ id: 50 }],
    relatedTasks: [{
      id: 43,
      agentActivities: [{ id: "other", text: "clean:Related work" }],
      relationType: "RELATED",
      direction: "outgoing",
    }],
    comments: [{ id: 55, author: "Owner", text: "clean:Ready", createdAt: created.toISOString() }],
    agentActivities: [{ id: "main", text: "clean:Main work" }],
    linkedPRs: [],
    commentCount: 1,
    truncated: false,
  });
});

test("the MCP task context omits the description blob and keeps its payload", async () => {
  const { stubs, taskQueries } = fixture({
    mapRelatedTaskContext: async ({ id }) => ({ id, agentActivities: [] }),
    loadTaskAgentActivities: async () => [{ id: "main", text: "Main work" }],
  });
  const skillContext = { summary: "none", active_skills: [], instructions: "" };
  const { GET } = loadModule("src/lib/mcp/operations/tasks/context/operation.ts", {
    ...stubs,
    "next/server": { NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      checkMcpRouteRateLimit: async () => null,
      validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId: null, teamScope: null }),
    },
    "@/lib/mcp/skills/context": { getMcpSkillContext: async () => skillContext },
    "@/lib/mcp/tasks/previousTicketNumbers": { nameMovedTicketKeys: async (_userId, tasks) => tasks },
    "@/lib/pullRequests/githubPullRequests": {
      derivePullRequestDisplayState: () => "open",
      parseGithubPullRequestUrl: () => null,
    },
    "@/lib/pullRequests/taskPullRequests": { refreshTaskPullRequests: async (_taskId, pullRequests) => pullRequests },
  });

  const response = await GET({
    nextUrl: { searchParams: new URLSearchParams({ task_id: "42", project_id: "15" }) },
  });

  assert.equal(response.status, 200);
  assertBlobOmitted(taskQueries);
  assert.deepEqual(response.body, {
    success: true,
    task: {
      id: 42,
      ticketNumber: "TST-42",
      title: "Ticket",
      description: "Body",
      section: "Todo",
      labels: [],
      assignees: [],
      priority: null,
      dueDate: null,
      savedContent: [],
    },
    skill_context: skillContext,
    parent: null,
    subtasks: [{ id: 50 }],
    relatedTasks: [{ id: 43, agentActivities: [], relationType: "RELATED", direction: "outgoing" }],
    comments: [{ id: 55, author: "Owner", text: "Ready", createdAt: created.toISOString() }],
    agentActivities: [{ id: "main", text: "Main work" }],
    pullRequests: [],
    linkedPRs: [],
    linkedPRsTruncated: false,
    commentCount: 1,
    truncated: false,
  });
});
