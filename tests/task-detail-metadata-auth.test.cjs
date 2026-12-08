const assert = require("node:assert/strict");
const test = require("node:test");
const { load } = require("./task-route-loader.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");

function harness(userId) {
  const calls = [];
  const unrelated = {
    "@/lib/agents/publicAgent": {}, "@/lib/cycles": {}, "@/lib/agents/visibility": {},
    "@/utils/controllers/notifications/visibleInboxScope": {},
  };
  const { projectContentAccessWhere } = load("src/utils/controllers/projects/getAllIncludes.ts", unrelated);
  const mocks = {
    "@/lib/auth/serverUser": { getServerCookieUser: async () => { calls.push(["session"]); return userId === null ? null : { id: userId }; } },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere },
    "@/utils/controllers/taskDetail/load": { parseDetailSlug: slug =>
      slug?.[0] === "project-7049" && slug?.[1] === "318" ? { projectId: 7049, uniqueIndex: 318 } : null },
    "@/lib/prisma": { default: { task: { findFirst: async query => {
      calls.push(["task", query]);
      const project = { ownerId: 985, members: [{ userId: 42, agentId: null }, { userId: 43, agentId: "agent-only" }] };
      if (query.where.project && !query.where.project.OR.some(branch =>
        branch.ownerId === project.ownerId || (branch.members && project.members.some(member =>
          member.userId === branch.members.some.userId && member.agentId === branch.members.some.agentId)))) return null;
      return { title: "Private title", ticketNumber: "PRIVATE-318" };
    } } } },
  };
  const { generateMetadata } = loadModule("src/app/detail/[...slug]/page.tsx", new Proxy({}, { has: () => true, get: (_, name) => name === "@/lib/prisma" ? { __esModule: true, ...mocks[name] } : mocks[name] ?? {} }));
  return { generateMetadata, calls };
}

for (const userId of [2343, 43, null, 985, 42]) {
  test(`detail metadata: user ${userId} only receives titles with human board access`, async () => {
    const h = harness(userId);
    const result = await h.generateMetadata({ params: Promise.resolve({ slug: ["project-7049", "318"] }) });
    assert.deepEqual(result, { title: [985, 42].includes(userId) ? "PRIVATE-318 Private title - Hypertask" : "Hypertask" });
    assert.deepEqual(h.calls.map(([kind]) => kind), userId === null ? ["session"] : ["session", "task"]);
    if (userId !== null) {
      assert.equal(h.calls[1][1].where.projectId, 7049);
      assert.equal(h.calls[1][1].where.uniqueIndex, 318);
      assert.deepEqual(h.calls[1][1].select, { title: true, ticketNumber: true });
    }
  });
}

test("detail metadata: malformed slug does not query session or task content", async () => {
  const h = harness(985);
  assert.deepEqual(await h.generateMetadata({ params: Promise.resolve({ slug: ["project-7049"] }) }), { title: "Hypertask" });
  assert.deepEqual(h.calls, []);
});
