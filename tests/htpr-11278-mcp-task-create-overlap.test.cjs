const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const file = "src/lib/mcp/operations/tasks/create/operation.ts";
const validators = loadModule("src/lib/mcp/tasks/validators.ts");
const settle = () => new Promise((resolve) => setImmediate(resolve));
const boardReads = ["access", "membership"];
const detailReads = ["section", "labels", "parent", "members"];
const passing = {
  access: { project: { uniqueIdentifier: "HTPR", teamId: 1 }, error: null },
  membership: true,
  section: { section: { id: 5, section_title: "To do" }, error: null },
  labels: [{ id: "label-a", value: "Speed" }],
  parent: { error: null },
  members: { invalidIds: [], error: null },
};
const failing = {
  section: { section: null, error: { status: 404, message: "section missing" } },
  labels: [],
  parent: { error: { status: 404, message: "parent missing" } },
  members: { invalidIds: [12], error: null },
};
const fullBody = { project_id: 15, title: "Ticket", section_id: 5, labels: ["Speed"], parent_task_id: 8, assignee: [12] };

function harness({ agentId = "agent-a", body = fullBody } = {}) {
  const started = [];
  const created = [];
  const gates = Object.fromEntries([...boardReads, ...detailReads].map((name) => [name, Promise.withResolvers()]));
  const read = (name) => () => {
    started.push(name);
    return gates[name].promise;
  };
  const { POST } = loadModule(file, {
    "@/lib/planLimits": { isPlanLimitReachedError: () => false, planLimitResponse: () => null },
    "@/lib/media/inlineAgentImages.server": { inlineAgentImagesForUser: async (html) => html },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId, teamScope: null }),
      checkMcpRouteRateLimit: async () => null,
      readMcpRouteJsonBody: async (request) => ({ ok: true, body: request.body }),
    },
    "@/lib/mcp/operationContext": { getMcpOperationContext: () => null },
    "@/lib/mcp/tasks/validators": validators,
    "@/lib/mcp/tasks/services": {
      validateProjectAccess: read("access"),
      getSectionForTask: read("section"),
      validateParentTask: read("parent"),
      validateProjectMemberIds: read("members"),
      matchLabelIds: (known, wanted) => ({
        ids: known.filter(({ value }) => wanted.includes(value)).map(({ id }) => id),
        unresolved: wanted.filter((value) => !known.some((label) => label.value === value)),
      }),
      createTask: async (data) => {
        created.push(data);
        return { id: 1 };
      },
    },
    "@/lib/mcp/tasks/composeCreate": { composeCreate: async () => null },
    "@/lib/mcp/tasks/mappers": { mapTaskToDetail: (task) => task },
    "@/lib/mcp/idempotency/idempotencyStore": {
      IdempotencyAccessError: class extends Error {},
      IdempotencyInProgressError: class extends Error {},
      normalizeIdempotencyKey: () => null,
      withIdempotency: async (_operation, _user, _key, _body, run) => run(),
    },
    "@/utils/controllers/agents/boardMembers": { isAgentOnBoard: read("membership") },
    "@/lib/mcp/agents/scopes": { requireRole: async () => null },
    "@/lib/mcp/agents": { getMcpSessionAgentSummary: async () => null },
    "@/lib/prisma": { default: { label: { findMany: read("labels") } } },
  });
  const settleReads = (names, outcomes = {}) => {
    for (const name of names) {
      const outcome = Object.hasOwn(outcomes, name) ? outcomes[name] : passing[name];
      if (outcome instanceof Error) gates[name].reject(outcome);
      else gates[name].resolve(outcome);
    }
  };
  const post = () => POST({ body, headers: { get: () => null } });
  return { post, started, created, settleReads };
}

async function refusal(response) {
  const { field, message } = await response.json();
  return { status: response.status, field, message };
}

test("board access and agent membership start together, before any board detail read", async () => {
  const run = harness();
  const pending = run.post();
  await settle();
  assert.deepEqual(run.started, boardReads);
  run.settleReads(["membership"]);
  await settle();
  assert.deepEqual(run.started, boardReads);
  run.settleReads(["access", ...detailReads]);
  assert.equal((await pending).status, 200);
});

const denied = { project: null, error: { status: 403, message: "no board access" } };
for (const [name, membership] of [
  ["a false membership", false],
  ["a rejected membership", new Error("membership failed")],
]) {
  test(`an access refusal wins over ${name} and no board detail is read`, async () => {
    const run = harness();
    const pending = run.post();
    await settle();
    run.settleReads(["membership"], { membership });
    await settle();
    run.settleReads(["access"], { access: denied });
    assert.deepEqual(await refusal(await pending), { status: 403, field: "project_id", message: "no board access" });
    assert.deepEqual(run.started, boardReads);
  });
}

test("an agent outside the board is refused and no board detail is read", async () => {
  const run = harness();
  run.settleReads(boardReads, { membership: false });
  const result = await refusal(await run.post());
  assert.equal(result.status, 403);
  assert.match(result.message, /not a member of this board/);
  assert.deepEqual(run.started, boardReads);
});

test("rejected board checks surface access first, then membership, and read no board detail", async () => {
  const access = new Error("access failed");
  const membership = new Error("membership failed");
  for (const [outcomes, expected] of [[{ access, membership }, access], [{ membership }, membership]]) {
    const run = harness();
    const rejected = assert.rejects(run.post(), (error) => error === expected);
    await settle();
    run.settleReads(["membership"], outcomes);
    await settle();
    run.settleReads(["access"], outcomes);
    await rejected;
    assert.deepEqual(run.started, boardReads);
  }
});

test("section, label, parent, and member reads start together and feed the created task", async () => {
  const run = harness();
  run.settleReads(boardReads);
  const pending = run.post();
  await settle();
  assert.deepEqual(run.started, [...boardReads, ...detailReads]);
  assert.equal(run.created.length, 0);
  run.settleReads(detailReads.toReversed());
  assert.equal((await pending).status, 200);
  const [{ sectionId, labels, parentTaskId, assigneeIds }] = run.created;
  assert.deepEqual({ sectionId, labels, parentTaskId, assigneeIds }, { sectionId: 5, labels: ["label-a"], parentTaskId: 8, assigneeIds: [12] });
});

test("a person creating a plain task skips membership, label, and member reads", async () => {
  const run = harness({ agentId: null, body: { project_id: 15, title: "Ticket" } });
  run.settleReads(["access", "section", "parent"]);
  assert.equal((await run.post()).status, 200);
  assert.deepEqual(run.started, ["access", "section", "parent"]);
});

const fields = { section: "section_id", labels: "labels", parent: "parent_task_id", members: "assignee" };
for (const [index, first] of detailReads.entries()) {
  const later = detailReads.slice(index + 1);
  const laterErrors = Object.fromEntries(later.map((name) => [name, new Error(`${name} failed`)]));
  test(`a ${first} problem wins over every later detail problem`, async () => {
    for (const outcomes of [failing, { ...laterErrors, [first]: failing[first] }]) {
      const run = harness();
      run.settleReads(boardReads);
      const pending = run.post();
      await settle();
      run.settleReads(later, outcomes);
      await settle();
      run.settleReads(detailReads.slice(0, index));
      run.settleReads([first], outcomes);
      const result = await refusal(await pending);
      assert.equal(result.field, fields[first]);
      assert.equal(result.status, first === "members" ? 400 : 404);
      assert.equal(run.created.length, 0);
    }
    const expected = new Error(`${first} failed`);
    const run = harness();
    run.settleReads(boardReads);
    const rejected = assert.rejects(run.post(), (error) => error === expected);
    await settle();
    run.settleReads(detailReads, { ...laterErrors, [first]: expected });
    await rejected;
    assert.equal(run.created.length, 0);
  });
}
