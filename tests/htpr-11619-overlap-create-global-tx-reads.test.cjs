const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const USER = 6;
const SECTION = { id: 9, section_title: "Backlog" };
const PROJECT = { uniqueIdentifier: "TEST", firstTaskPointerTaskId: null };
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));
const fail = (message) => async () => { throw new Error(message); };

function createTask({
  section = async () => SECTION,
  project = async () => PROJECT,
  index = async () => 41,
  create = fail("task write reached"),
  sectionId = SECTION.id,
}) {
  const tx = {
    $executeRaw: async () => undefined,
    section: { findFirst: section },
    project: { findUnique: project },
    task: { create },
  };
  const { POST } = loadModule("src/lib/api/task-writes/create-global.ts", {
    "@/lib/storage/verifyTaskAttachmentLinks": {},
    "@/lib/planLimits": { isPlanLimitReachedError: () => false },
    "@/lib/media/inlineAgentImages.server": {},
    "@/lib/auth/agentScope": { recordAgentBoardScopeMiss: () => undefined },
    "@/utils/controllers/tasks/parentTaskAccess": { ParentTaskNotFoundError: class extends Error {} },
    "@/lib/ai/taskWriterDueDate": {},
    "@prisma/client": { Prisma: { PrismaClientKnownRequestError: class extends Error {} } },
    "@/lib/ai/composeTaskTarget": {},
    "@/lib/prisma": { default: {
      user: { findUnique: async () => ({ id: USER }) },
      project: { findFirst: async () => ({ id: 15 }) },
    } },
    "@/utils/controllers/tasks/getNextUniqueTaskIndex": { getNextUniqueTaskIndex: index },
    "@/utils/generateRank": {},
    "@/lib/mcp/webhooks/taskEvents": { createTaskWithBoardWebhookOutbox: async (_db, _actor, callback) => callback(tx) },
    "@/lib/mcp/webhooks/outbox": {},
    "@/lib/agentWebhooks/outbox": {},
    "@/lib/telemetry/savedWork": {
      CREATION_AGENT_HEADER: "X-Hypertask-Creation-Agent",
      CREATION_CHANNEL_HEADER: "X-Hypertask-Creation-Channel",
      creationChannelFromHeader: () => "web",
    },
    "@/lib/auth/resolveActingAgent": { resolveActingAgent: () => ({ ok: true, agentId: null }) },
    "@/lib/auth/session": { SESSION_COOKIE: "ht_session", verifySession: () => null },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "@/utils/controllers/projects/archivedBoardTickets": { archivedBoardTicketRefusal: async () => null },
    "./create-global-effects": {},
    "./route": { taskWriteRoute: (options) => async (request, actor) => options.operation(await request.json(), actor, request) },
  });
  const body = { title: "Task", projectId: 15, ranking: "rank", sectionId };
  return POST({ headers: new Headers(), cookies: {}, json: async () => body }, { userId: USER });
}

const refusal = async (overrides) => {
  const response = await createTask(overrides);
  return [response.status, (await response.json()).message];
};

test("global create starts the section, project and index reads together", async () => {
  const started = [];
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const hold = (name, value) => async () => { started.push(name); await held; return value; };
  const written = [];
  const pending = createTask({
    section: hold("section", SECTION),
    project: hold("project", PROJECT),
    index: hold("index", 41),
    create: async ({ data }) => { written.push(data); throw new Error("stop after write"); },
  });
  const stopped = assert.rejects(pending, /stop after write/);
  await nextTurn();
  await nextTurn();
  assert.deepEqual([...started].sort(), ["index", "project", "section"]);
  assert.equal(written.length, 0);
  release();
  await stopped;
  assert.equal(written.length, 1);
  assert.equal(written[0].sectionId, 9);
  assert.equal(written[0].section, "Backlog");
  assert.equal(written[0].uniqueIndex, 41);
  assert.equal(written[0].ticketNumber, "TEST-41");
});

test("a missing section wins over project and index failures", async () => {
  const down = { section: async () => null, project: fail("project down"), index: fail("index down") };
  assert.deepEqual(await refusal(down), [400, "Section does not belong to this project"]);
  assert.deepEqual(await refusal({ ...down, sectionId: undefined }), [400, "No active section found"]);
});

test("read failures surface in section, project, index order", async () => {
  const down = { project: fail("project down"), index: fail("index down") };
  await assert.rejects(createTask({ ...down, section: fail("section down") }), /section down/);
  await assert.rejects(createTask(down), /project down/);
  await assert.rejects(createTask({ index: fail("index down") }), /index down/);
});
