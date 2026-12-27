const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const COMPED_TEAM = { id: "team-1", compedUntil: "2999-01-01T00:00:00.000Z", compedPlan: "Pro" };

function recorder(result) {
  const queries = [];
  const read = async (query) => {
    queries.push(query);
    return result;
  };
  return { queries, read };
}

function loadWithPrisma(file, prisma, stubs = {}) {
  return loadModule(file, { "@/lib/prisma": { default: prisma }, ...stubs });
}

test("the plan lookup joins the team for a board and for a team id", async () => {
  const project = recorder({ team: COMPED_TEAM });
  const team = recorder(COMPED_TEAM);
  const { storePlanIdForProject } = loadWithPrisma("src/app/api/ai/_lib/planGate.ts", {
    project: { findUnique: project.read },
    team: { findUnique: team.read },
  });

  assert.equal(await storePlanIdForProject(15), "Pro");
  assert.equal(project.queries.length, 1);
  assert.equal(team.queries.length, 0);
  assert.equal(project.queries[0].relationLoadStrategy, "join");
  assert.deepEqual(project.queries[0].where, { id: 15 });

  assert.equal(await storePlanIdForProject(null, "team-1"), "Pro");
  assert.equal(project.queries.length, 1);
  assert.equal(team.queries.length, 1);
  assert.equal(team.queries[0].relationLoadStrategy, "join");
  assert.deepEqual(team.queries[0].where, { id: "team-1" });
});

test("the provider lookup joins the team and returns its settings", async () => {
  const settings = { anthropic: { enabled: false } };
  const project = recorder({ id: 15, teamId: "team-1", team: { aiProviderSettings: settings } });
  const { getProjectTeamProviderContext } = loadWithPrisma("src/app/api/ai/_lib/providerGate.ts", {
    project: { findFirst: project.read },
  });

  assert.deepEqual(await getProjectTeamProviderContext(15, 6), { projectId: 15, teamId: "team-1", settings });
  assert.equal(project.queries.length, 1);
  assert.equal(project.queries[0].relationLoadStrategy, "join");
  assert.equal(project.queries[0].where.id, 15);
});

test("ticket context and ticket images join descriptions and comments", async () => {
  const task = recorder([]);
  const { loadCurrentTaskContext } = loadWithPrisma("src/app/api/ai/_lib/currentTaskContext.ts", {
    task: { findMany: task.read },
  });

  assert.equal(await loadCurrentTaskContext([123], 6), "");
  assert.equal(task.queries.length, 1);
  assert.equal(task.queries[0].relationLoadStrategy, "join");

  const images = recorder([
    {
      description_: { content: '<img src="https://example.test/a.png">' },
      comments: [{ text: '<img src="https://example.test/b.gif">' }],
    },
  ]);
  const { loadCurrentTaskImages } = loadWithPrisma(
    "src/app/api/ai/_lib/currentTaskContext.ts",
    { task: { findMany: images.read } },
    { "@/lib/mcp/webhooks/ssrfGuard": { assertSafeWebhookTarget: async () => ({ ok: true }) } },
  );

  assert.deepEqual(await loadCurrentTaskImages([123], 6), [
    { url: "https://example.test/a.png", mimeType: "image/png", type: "image" },
    { url: "https://example.test/b.gif", mimeType: "image/gif", type: "image" },
  ]);
  assert.equal(images.queries.length, 1);
  assert.equal(images.queries[0].relationLoadStrategy, "join");
  assert.deepEqual(images.queries[0].where.id, { in: [123] });
});
