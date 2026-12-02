const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const { loadModule: load } = require("./helpers/loadModule.cjs");

async function seed() {
  const tasks = [];
  const markers = [];
  const assignments = [];
  let nextSection = 10;
  const prisma = {
    section: { create: async ({ data }) => ({ id: nextSection++, ...data }) },
    user: { findUnique: async () => ({ id: 900 }) },
    project: { update: async ({ where, data }) => { assert.equal(where.id, 7); markers.push(data); return data; } },
  };
  const { createOnboardingSampleBoardProject } = load("src/utils/controllers/users/completeOnboardingStep.ts", {
    "@/lib/planLimits": { isPlanLimitsEnabled: async () => false, isPlanLimitReachedError: () => false },
    "@/lib/mcp/boards/createBoardFromManifest": {},
    "@/lib/telemetry/savedWork": { enqueueBoardCreated: async () => "seed", processAnalyticsIntentSoon() {} },
    "@/utils/helperFunctions/helperFunctions": { getSequentialLetters: () => "MYB" },
    "@/utils/controllers/logs/createLog": { __esModule: true, default() {} },
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@/lib/subscription": { stripe: {} },
    "../projects/create": { createProjectViewAndCreateDefault() {} },
    "@/lib/configs/general.config": { generalConfig: { hyperAiId: 900 } },
    "../projects/createProjectWithStableName": { createProvisionedProjectWithStableName: async () => ({ id: 7, uniqueIdentifier: "MYB" }) },
    "../tasks/createTaskCore": { createProvisionedTaskCore: async (options) => { tasks.push(options); return { task: { id: 71 } }; } },
    "../assignees/assign": { __esModule: true, default: async (...args) => assignments.push(args) },
    "@/lib/stripeCustomerName": { stripeCustomerName() {} },
  });
  await createOnboardingSampleBoardProject({ exist_user: { id: 2343 }, boardTitle: "MyBoard", Team: { id: "team", title: "MyTeam" }, googleAccount: { id: "google" } });
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].sectionId, 10);
  assert.equal(tasks[0].userId, 900);
  assert.equal(tasks[0].projectId, 7);
  assert.equal(assignments[0][2], 71);
  return { task: tasks[0], markers };
}

test("seeded board gets the connect-your-AI copy and stores immutable task/column IDs", async () => {
  const { task, markers } = await seed();
  assert.equal(task.title, "Connect your AI to Hypertask");
  const dom = new JSDOM(task.description);
  const text = dom.window.document.body.textContent;
  for (const tool of ["Claude", "ChatGPT", "Claude Code", "Codex", "Cursor", "VS Code"]) assert.ok(text.includes(tool));
  const code = [...dom.window.document.querySelectorAll("code")].map((node) => node.textContent);
  assert.equal(code.find((value) => value === "https://mcp.hypertask.ai/mcp"), "https://mcp.hypertask.ai/mcp");
  assert.equal(code.find((value) => value === "claude mcp add --transport http hypertask https://mcp.hypertask.ai/mcp"), "claude mcp add --transport http hypertask https://mcp.hypertask.ai/mcp");
  assert.equal(code.find((value) => value === "curl -fsSL https://hypertask.ai/install | sh"), "curl -fsSL https://hypertask.ai/install | sh");
  assert.equal(code.find((value) => value === "irm https://hypertask.ai/install.ps1 | iex"), "irm https://hypertask.ai/install.ps1 | iex");
  assert.ok(code.includes("hypertask login --token <your-agent-token>"));
  assert.match(text, /Approve and connect/);
  assert.match(text, /Never post the token in a task or chat/);
  assert.match(text, /Bare hypertask login does not sign in today/);
  assert.doesNotMatch(task.description, /npm|login --code/);
  assert.deepEqual(markers, [{ firstTaskPointerTaskId: 71, firstTaskPointerSectionId: 10 }]);
  dom.window.close();
});
