const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const { loadModule: load } = require("./helpers/loadModule.cjs");

const browserKey = "htpr-9530-onboarding-cli-browser-login";

async function seed(browserLoginEnabled = true, { sample = false } = {}) {
  const tasks = [];
  const manifests = [];
  const markers = [];
  const assignments = [];
  const reads = [];
  let nextSection = 10;
  const prisma = {
    section: { create: async ({ data }) => ({ id: nextSection++, ...data }) },
    user: { findUnique: async () => ({ id: 900 }) },
    project: { update: async ({ where, data }) => { assert.equal(where.id, 7); markers.push(data); return data; }, findUniqueOrThrow: async () => ({ id: 7 }) },
  };
  const { createOnboardingSampleBoardProject } = load("src/utils/controllers/users/completeOnboardingStep.ts", {
    "@/lib/planLimits": { isPlanLimitsEnabled: async () => sample, isPlanLimitReachedError: () => false },
    "@/lib/mcp/boards/createBoardFromManifest": { createBoardFromManifest: async (options) => { manifests.push(options.manifest); return { board: { id: 7 }, tasks: [{ id: 71 }] }; } },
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
    "@/lib/flags": {
      HTPR_9530_ONBOARDING_CLI_BROWSER_LOGIN_FLAG: browserKey,
      isFeatureEnabled: async (flag, userId) => {
        assert.equal(userId, 2343);
        assert.equal(flag, browserKey);
        reads.push(flag);
        return browserLoginEnabled;
      },
    },
  });
  await createOnboardingSampleBoardProject({ exist_user: { id: 2343 }, boardTitle: "MyBoard", Team: { id: "team", title: "MyTeam" }, googleAccount: { id: "google" } });
  if (sample) {
    assert.equal(manifests.length, 1);
    assert.equal(manifests[0].tasks.at(-1).title, "Connect your AI to Hypertask");
  } else {
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].sectionId, 10);
    assert.equal(tasks[0].userId, 900);
    assert.equal(tasks[0].projectId, 7);
  }
  assert.equal(assignments[0][2], 71);
  return { task: sample ? manifests[0].tasks.at(-1) : tasks[0], markers, reads };
}

function textOf(description) {
  const dom = new JSDOM(description);
  const text = dom.window.document.body.textContent;
  const code = [...dom.window.document.querySelectorAll("code")].map((node) => node.textContent);
  dom.window.close();
  return { text, code };
}

test("seeded board gets the connect-your-AI copy and stores immutable task/column IDs", async () => {
  const { task, markers, reads } = await seed();
  assert.equal(task.title, "Connect your AI to Hypertask");
  const { text, code } = textOf(task.description);
  for (const tool of ["Claude", "ChatGPT", "Claude Code", "Codex", "Cursor", "VS Code"]) assert.ok(text.includes(tool));
  assert.ok(code.includes("https://mcp.hypertask.ai/mcp"));
  assert.ok(code.includes("claude mcp add --transport http hypertask https://mcp.hypertask.ai/mcp"));
  assert.ok(code.includes("curl -fsSL https://hypertask.ai/install | sh"));
  assert.ok(code.includes("irm https://hypertask.ai/install.ps1 | iex"));
  assert.ok(code.includes("hypertask login"));
  assert.match(text, /Approve and connect/);
  assert.match(text, /Never post the token in a task or chat/);
  assert.doesNotMatch(task.description, /npm|login --code/);
  assert.deepEqual(reads, [browserKey]);
  assert.deepEqual(markers, [{ firstTaskPointerTaskId: 71, firstTaskPointerSectionId: 10 }]);
});

test("HTPR-9530 onboarding CLI step uses browser sign-in", async () => {
  const { task } = await seed(true);
  const { text } = textOf(task.description);
  assert.match(text, /hypertask login: it opens your browser to authorize/);
  assert.doesNotMatch(text, /does not sign in today/);
  assert.doesNotMatch(text, /--token/);
  assert.doesNotMatch(text, /app\.hypertask\.ai\/agents/);
});

test("HTPR-9530 off keeps the previous token sentence, agents page included", async () => {
  const { task } = await seed(false);
  const { text, code } = textOf(task.description);
  assert.ok(code.includes("hypertask login --token <your-agent-token>"));
  assert.match(text, /https:\/\/app\.hypertask\.ai\/agents/);
  assert.match(text, /Bare hypertask login does not sign in today/);
  assert.doesNotMatch(text, /hypertask login: it opens your browser/);
});

test("HTPR-9530 sample-board path follows the flag off and on", async () => {
  const off = textOf((await seed(false, { sample: true })).task.description).text;
  assert.match(off, /hypertask login --token <your-agent-token>/);
  const on = textOf((await seed(true, { sample: true })).task.description).text;
  assert.match(on, /hypertask login: it opens your browser to authorize/);
  assert.doesNotMatch(on, /--token/);
});

test("HTPR-9530 no other onboarding sign-in surface prescribes a token", () => {
  for (const file of ["src/components/PageComponents/Onboarding/Screens/ConnectAIOnboardingScreen.tsx", "public/llms.txt"]) {
    const source = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
    assert.ok(source.includes("hypertask login"), file);
    assert.doesNotMatch(source, /login --token/, file);
  }
});
