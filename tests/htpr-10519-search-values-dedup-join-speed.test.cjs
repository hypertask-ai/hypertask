const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");

const person = (id, displayName) => ({
  id, displayName, email: `${displayName.toLowerCase()}@test`,
  members: [], tasks: [], assignees: [],
});
const response = () => {
  const result = { statusCode: 200, body: null };
  const res = {
    status(code) { result.statusCode = code; return res; },
    json(body) { result.body = body; return res; },
  };
  return { res, result };
};
function createHandler(prisma) {
  return load("src/pages/api/search/values.ts", {
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run() },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({ ownerId: 6 }) },
    "@/lib/prisma": { default: prisma },
  }).default;
}

test("empty value with short prefix skips the recent people scan and joins relations", async () => {
  const userCalls = [];
  const prisma = {
    project: { findMany: async () => [{ id: 7, title: "Visible" }] },
    task: { findMany: async () => [] },
    assignees: { findMany: async () => [] },
    user: {
      findMany: (args) => {
        userCalls.push(args);
        return Promise.resolve([person(1, "Alice"), person(2, "Bob")]);
      },
    },
  };
  const { res, result } = response();
  await createHandler(prisma)({ method: "GET", headers: {}, query: { operator: "from", value: "", boardId: "7" } }, res);
  assert.equal(result.statusCode, 200);
  assert.equal(userCalls.length, 1);
  assert.equal(userCalls[0].relationLoadStrategy, "join");
  assert.equal(userCalls[0].where.AND[1].OR[0].displayName.startsWith, "");
  assert.deepEqual(result.body.candidates.map((item) => item.id).sort(), [1, 2]);
});

test("non-empty value excludes prefix ids from recent people and joins all relation reads", async () => {
  let prefixArgs, recentArgs, containsArgs;
  const prisma = {
    project: { findMany: async () => [{ id: 7, title: "Visible" }] },
    task: { findMany: async () => [{ userId: 1 }, { userId: 2 }] },
    assignees: { findMany: async () => [{ userId: 2 }] },
    user: {
      findMany: (args) => {
        const filter = args.where.AND?.[1];
        if (filter?.id?.in) {
          recentArgs = args;
          return Promise.resolve([person(1, "Alice"), person(2, "Albert")].filter((row) => filter.id.in.includes(row.id)));
        }
        if (args.where.AND?.[2]?.NOT) {
          containsArgs = args;
          return Promise.resolve([]);
        }
        if (filter?.OR?.[0]?.displayName?.startsWith !== undefined) {
          prefixArgs = args;
          return Promise.resolve([person(1, "Alice")]);
        }
        return Promise.resolve([]);
      },
    },
  };
  const { res, result } = response();
  await createHandler(prisma)({ method: "GET", headers: {}, query: { operator: "assignee", value: "al", boardId: "7" } }, res);
  assert.equal(result.statusCode, 200);
  assert.equal(prefixArgs.relationLoadStrategy, "join");
  assert.equal(recentArgs.relationLoadStrategy, "join");
  assert.deepEqual(recentArgs.where.AND[1].id.in, [2]);
  assert.equal(containsArgs.relationLoadStrategy, "join");
  assert.deepEqual(result.body.candidates.map((item) => item.id).sort(), [1, 2]);
});

test("empty label scope skips the taskLabel groupBy count query", async () => {
  let countCalls = 0;
  const prisma = {
    project: { findMany: async () => [{ id: 7, title: "Visible" }] },
    label: { findMany: async () => [] },
    taskLabel: { groupBy: async () => { countCalls += 1; return []; } },
  };
  const { res, result } = response();
  await createHandler(prisma)({ method: "GET", headers: {}, query: { operator: "label", value: "", boardId: "7" } }, res);
  assert.equal(result.statusCode, 200);
  assert.equal(countCalls, 0);
  assert.deepEqual(result.body, { candidates: [] });
});
