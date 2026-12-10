const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

function loadHello(projects) {
  return loadModule("src/lib/mcp/hello/getHelloPayload.ts", {
    "@/lib/prisma": { default: { project: { findMany: async () => projects, findFirst: async () => projects[0] ?? null }, agent: { findUnique: async () => null } } },
    "@/lib/flags": { isFeatureEnabled: async () => false },
    "@/lib/mcp/auth": {
      checkMcpRateLimit: async () => null,
      createUnauthorizedResponse: () => null,
      validateMcpAuth: async () => null,
    },
    "@/utils/controllers/projects/getAllIncludes": { getProjectListingWhere: () => ({}) },
  });
}

const ctx = { user: { id: 985, displayName: "QA", email: "qa@example.test" }, agentId: "agent-runner-1" };
const board = { id: 4060, name: "agents", title: "Agents & Infra", playbook: null, ai_custom_instructions: [] };

test("hello teaches agents every app URL format with the ticket-number rule", async () => {
  const mod = loadHello([board]);
  const { urlFormats } = await mod.getHelloPayload(ctx);
  assert.equal(urlFormats.ticket, "https://app.hypertask.ai/detail/project-{boardId}/{taskNumber}");
  assert.equal(urlFormats.comment, "https://app.hypertask.ai/detail/project-{boardId}/{taskNumber}#comment-{commentId}");
  assert.equal(urlFormats.board, "https://app.hypertask.ai/project?id={boardId}");
  assert.equal(urlFormats.boardView, "https://app.hypertask.ai/project?id={boardId}&view={viewSlug}");
  assert.equal(urlFormats.inboxSplit, "https://app.hypertask.ai/inbox?split={splitName}&projectId={boardId}");
  assert.equal(urlFormats.page, "https://app.hypertask.ai/page/{pagePublicId}");
  assert.match(urlFormats.rules, /HTPR-7321 is 7321/);
  assert.match(urlFormats.rules, /never the global task id/);
});

test("each board keeps its ticket template and gains its own board link", async () => {
  const mod = loadHello([board]);
  const { boards } = await mod.getHelloPayload(ctx);
  assert.deepEqual(boards, [{
    id: 4060,
    name: "agents",
    title: "Agents & Infra",
    boardUrl: "https://app.hypertask.ai/project?id=4060",
    taskUrlTemplate: "https://app.hypertask.ai/detail/project-4060/{taskNumber}",
  }]);
});

test("hello capabilities explain hidden agent logs and human-facing kinds", () => {
  const mod = loadHello([board]);
  const { comments } = mod.HELLO_CAPABILITIES;
  assert.match(comments, /^An agent comment with no kind is saved to the agent log/);
  assert.match(comments, /Add kind question, qa or done to post for people/);
  assert.match(comments, /question for a decision by a person/);
  assert.match(comments, /qa for a QA verdict/);
  assert.match(comments, /done for the closing summary/);
  assert.match(comments, /react with an emoji instead of posting an ack comment/);
});
