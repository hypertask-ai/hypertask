const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const { loadModule } = require("./helpers/loadModule.cjs");

function createHarness({ existingTask }) {
  const sectionQueries = [];
  const createQueries = [];
  const tx = {
    $executeRaw: async () => {},
    project: { findUnique: async () => ({ uniqueIdentifier: "TEST", firstTaskPointerTaskId: null }) },
    task: {
      create: async (args) => {
        createQueries.push(args);
        return {
          id: 101,
          projectId: 15,
          title: args.data.title,
          ticketNumber: args.data.ticketNumber,
          uniqueIndex: args.data.uniqueIndex,
          status: "Normal",
          dueDate: null,
          startDate: null,
          sectionId: args.data.sectionId,
          section: args.data.section,
          project: { teamId: 2 },
          priority: args.data.priority ? { id: "priority", ...args.data.priority.create } : null,
          taskLabels: [],
        };
      },
    },
  };
  const prisma = {
    project: { findFirst: async () => ({ id: 15, name: "Board", title: "Board", status: "Normal" }) },
    section: {
      findFirst: async (args) => {
        sectionQueries.push(args);
        return { id: 9, section_title: "Backlog" };
      },
    },
    task: { findFirst: async () => existingTask },
    team_Activity: { updateMany: async () => ({ count: 1 }) },
    drafts: { create: async () => undefined },
  };
  const create = loadModule("src/utils/controllers/tasks/create.ts", {
    "@vercel/functions": { waitUntil: () => undefined },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false, planLimitResponse: () => ({ status: 400, body: {} }) },
    "@/lib/auth/agentScope": { recordAgentBoardScopeMiss: () => undefined },
    "@/utils/controllers/projects/archivedBoardTickets": {
      ArchivedBoardTicketError: class extends Error {},
      assertBoardTakesNewTickets: async () => undefined,
    },
    "../description/common-description-create": { default: async () => undefined },
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/logs/quietPersonalLog": { logPersonal: async () => undefined },
    "@/lib/ai/labelClassifier": { scheduleClassifyNewTaskAiLabels: () => undefined },
    "./getNextUniqueTaskIndex": { getNextUniqueTaskIndex: async () => 42 },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "@/utils/controllers/assignees/autoAssignForSection": { autoAssignForSection: async () => "ready" },
    "@/lib/mcp/webhooks/taskEvents": {
      createTaskWithBoardWebhookOutbox: async (_db, _actor, callback) => {
        const outcome = await callback(tx);
        return { result: outcome.result, boardWebhookDeliveryIds: [] };
      },
    },
    "@/lib/mcp/webhooks/outbox": { publishBoardWebhookDeliveries: async () => undefined },
    "@/lib/agentWebhooks/outbox": {
      persistAgentTaskCreatedPending: async () => undefined,
      markAgentTaskCreatedReady: async () => undefined,
      emitAgentTaskCreatedWebhook: async () => undefined,
    },
    "@/utils/controllers/turbopuffer/turbopufferHelper": { upsertTaskToTurbopuffer: async () => undefined },
  }).default;
  return { create, sectionQueries, createQueries };
}

for (const [label, index, existingTask] of [["urgent", 0, { id: 1 }], ["normal", 1, null]]) {
  test(`task create joins both ${label} task create branches and slims the section lookup`, async () => {
    const harness = createHarness({ existingTask });
    const result = await harness.create({
      title: "Task",
      description: "",
      section: "Backlog",
      userId: 7,
      ranking: "rank",
      projectId: 15,
      sectionId: 9,
      index,
      currentUser: { id: 7 },
    });
    assert.equal(result.status, 200);
    assert.deepEqual(harness.sectionQueries[0].select, { id: true, section_title: true });
    assert.equal(harness.createQueries.length, 1);
    assert.equal(harness.createQueries[0].relationLoadStrategy, "join");
  });
}

test("task single joins its lookups, update, description reread, and detail read", () => {
  const source = fs.readFileSync("src/utils/controllers/tasks/single.ts", "utf8");
  const parsed = ts.createSourceFile("single.ts", source, ts.ScriptTarget.Latest, true);
  const calls = [];
  const visit = (node) => {
    if (ts.isCallExpression(node) && /^(prisma|tx)\.task\.(findUnique|update|findUniqueOrThrow)$/.test(node.expression.getText(parsed))) {
      calls.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  assert.deepEqual(calls.map((call) => call.expression.getText(parsed)), [
    "prisma.task.findUnique",
    "tx.task.findUnique",
    "tx.task.update",
    "tx.task.findUniqueOrThrow",
    "prisma.task.findUnique",
  ]);
  for (const call of calls) {
    const arg = call.arguments[0];
    assert.ok(ts.isObjectLiteralExpression(arg));
    const prop = arg.properties.find(
      (entry) => ts.isPropertyAssignment(entry) && entry.name.getText(parsed) === "relationLoadStrategy",
    );
    assert.ok(prop, `${call.expression.getText(parsed)} sets relationLoadStrategy`);
    assert.ok(ts.isStringLiteral(prop.initializer));
    assert.equal(prop.initializer.text, "join");
  }
});
