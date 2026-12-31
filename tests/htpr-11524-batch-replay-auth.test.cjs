const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const principal = { userId: 6, agentId: null, teamScope: { teamId: "team", accessBinding: "owner:account:1" } };
const tasks = [{ id: 1, projectId: 15 }, { id: 2, projectId: 15 }, { id: 3, projectId: 16 }];
const projects = [{ id: 15 }, { id: 16 }];
const pages = [{ id: 7, publicId: "page-a" }, { id: 8, publicId: "page-b" }];

function setup({ wait = async () => {}, batched = true } = {}) {
  const calls = [];
  const model = (name, rows) => ({
    findFirst: async ({ where }) => {
      calls.push({ name, op: "findFirst", where });
      await wait();
      if (where.publicId !== undefined) return rows.find((row) => row.publicId === where.publicId) ?? null;
      return rows.find((row) => row.id === where.id && (where.projectId === undefined || row.projectId === where.projectId)) ?? null;
    },
    ...(batched ? {
      findMany: async ({ where }) => {
        calls.push({ name, op: "findMany", where });
        await wait();
        const field = where.publicId ? "publicId" : "id";
        return rows.filter((row) => where[field].in.includes(row[field]));
      },
    } : {}),
  });
  const { authorizeIdempotencyReplay, IdempotencyAccessError } = loadModule("src/lib/mcp/idempotency/authorizeReplay.ts", {
    "@/lib/prisma": { default: { task: model("task", tasks), project: model("project", projects), page: model("page", pages) } },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({ teamId: "team" }), savedViewBoardAccessWhere: () => ({}) },
  });
  return {
    calls,
    replay: (result) => authorizeIdempotencyReplay(result, principal),
    denied: (error) => error instanceof IdempotencyAccessError && error.status === 404,
  };
}

const sharedBoard = {
  tasks: [{ id: 1, projectId: 15 }, { id: 2, projectId: 15, parentTaskId: 1 }],
  task_id: 2,
  project_id: 15,
};

test("tasks sharing a board are checked with one task query and one board query in flight together", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { calls, replay } = setup({ wait: () => gate });
  const pending = replay(sharedBoard);
  await new Promise(setImmediate);
  const inFlight = calls.map(({ name, op, where }) => [name, op, where.id.in ?? [where.id]]);
  release();
  await pending;
  assert.deepEqual(inFlight, [["task", "findMany", [1, 2]], ["project", "findFirst", [15]]]);
  assert.equal(calls.length, 2);
  const project = { AND: [{ teamId: "team" }] };
  assert.deepEqual(calls.map(({ where: { id, ...access } }) => access), [{ project }, project]);
});

test("without findMany each distinct id is checked once", async () => {
  const { calls, replay, denied } = setup({ batched: false });
  await replay(sharedBoard);
  assert.deepEqual(calls.map(({ name, where }) => [name, where.id]), [["task", 1], ["task", 2], ["project", 15]]);
  await assert.rejects(replay({ task: { id: 1, projectId: 16 } }), denied);
});

test("pages are authorized by public id and by numeric id", async () => {
  const { replay, denied } = setup();
  await replay({ page: { id: 7, publicId: "page-a" } });
  await replay({ page: { id: 8 } });
  await assert.rejects(replay({ page: { id: 7, publicId: "page-missing" } }), denied);
  await assert.rejects(replay({ page: { id: 99 } }), denied);
});

for (const [name, result] of Object.entries({
  "an unauthorized task among authorized ones": { tasks: [{ id: 1 }, { id: 99 }] },
  "an unauthorized taskId field": { task: { id: 1 }, taskId: 99 },
  "an unauthorized board": { task: { id: 1 }, projectId: 99 },
  "a task paired with another accessible board": { task: { id: 1, projectId: 16 } },
  "one task listed under two accessible boards": { tasks: [{ id: 1, projectId: 16 }, { id: 1, projectId: 15 }] },
})) {
  test(`${name} is refused`, async () => {
    const { replay, denied } = setup();
    await assert.rejects(replay(result), denied);
  });
}

for (const result of [{ task: { id: "1" } }, { task: { id: 1.5 } }, { taskId: 2 ** 53 }, { projectId: "15" }, { success: true }]) {
  test(`${JSON.stringify(result)} is refused before any query`, async () => {
    const { calls, replay, denied } = setup();
    await assert.rejects(replay(result), denied);
    assert.equal(calls.length, 0);
  });
}
