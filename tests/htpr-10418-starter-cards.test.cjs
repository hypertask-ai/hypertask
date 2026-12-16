const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const FLAG = "htpr-10418-starter-cards";
const CLEAN_STARTER_CARD = {
  title: "Try assigning this task to your agent",
  description:
    "<p>Connect Claude Code, Cursor, Codex, or ChatGPT in the right sidebar to watch your agent pick up this card. Press <strong>C</strong> anywhere to add your first real task.</p>",
};

function onboardingHarness({ cleanStarterCard, sample }) {
  const tasks = [];
  const manifests = [];
  const markers = [];
  const assignments = [];
  let nextSection = 10;
  const prisma = {
    section: { create: async ({ data }) => ({ id: nextSection++, ...data }) },
    user: { findUnique: async () => ({ id: 900 }) },
    project: {
      update: async ({ where, data }) => {
        assert.equal(where.id, 7);
        markers.push(data);
        return data;
      },
      findUniqueOrThrow: async () => ({ id: 7 }),
    },
  };
  const { createOnboardingSampleBoardProject } = loadModule("src/utils/controllers/users/completeOnboardingStep.ts", {
    "@/lib/planLimits": { isPlanLimitsEnabled: async () => sample, isPlanLimitReachedError: () => false },
    "@/lib/mcp/boards/createBoardFromManifest": {
      createBoardFromManifest: async (options) => {
        manifests.push(options);
        return { board: { id: 7 }, tasks: options.manifest.tasks.map((_, index) => ({ id: 71 + index })) };
      },
    },
    "@/lib/telemetry/savedWork": { enqueueBoardCreated: async () => "seed", processAnalyticsIntentSoon() {} },
    "@/utils/helperFunctions/helperFunctions": { getSequentialLetters: () => "MYB" },
    "@/utils/controllers/logs/createLog": { __esModule: true, default() {} },
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@/lib/subscription": { stripe: {} },
    "../projects/create": { createProjectViewAndCreateDefault() {} },
    "@/lib/configs/general.config": { generalConfig: { hyperAiId: 900 } },
    "../projects/createProjectWithStableName": { createProvisionedProjectWithStableName: async () => ({ id: 7, uniqueIdentifier: "MYB" }) },
    "../tasks/createTaskCore": {
      createProvisionedTaskCore: async (options) => {
        const task = { id: 600 + tasks.length };
        tasks.push({ ...options, task: task.id });
        return { task };
      },
    },
    "../assignees/assign": { __esModule: true, default: async (...args) => assignments.push(args) },
    "@/lib/stripeCustomerName": { stripeCustomerName() {} },
    "@/lib/flags": stubFlags({ [FLAG]: (key, userId) => { assert.equal(key, FLAG); assert.equal(userId, 2343); return cleanStarterCard; } }),
    "@/lib/flags/definitions/htpr-10418-starter-cards": { HTPR_10418_STARTER_CARDS_FLAG: FLAG },
  });
  return {
    tasks,
    manifests,
    markers,
    assignments,
    create: () => createOnboardingSampleBoardProject({
      exist_user: { id: 2343 },
      boardTitle: "MyBoard",
      Team: { id: "team", title: "MyTeam" },
      googleAccount: { id: "google" },
    }),
  };
}

test("flag definition ships as an Everyone small improvement", () => {
  const definitions = loadModule("src/lib/flags/definitions/htpr-10418-starter-cards.ts");
  const definition = definitions.default;
  assert.equal(definitions.HTPR_10418_STARTER_CARDS_FLAG, FLAG);
  assert.equal(definition.key, FLAG);
  assert.equal(definition.kind, "improvement");
  assert.equal(definition.defaultMode, "EVERYONE");
  assert.equal(definition.shippedOn, "2026-12-16");
  assert.equal(definition.releaseRisk.risk, "small");
  assert.match(definition.releaseRisk.reason, /Off keeps the existing Connect your AI to Hypertask card unchanged/);
});

test("flag off keeps the single Connect your AI card on provisioned and manifest boards", async () => {
  for (const sample of [false, true]) {
    const h = onboardingHarness({ cleanStarterCard: false, sample });
    await h.create();
    if (sample) {
      assert.equal(h.manifests.length, 1);
      const { manifest, creation } = h.manifests[0];
      assert.equal(manifest.tasks.length, 1);
      assert.equal(manifest.tasks[0].title, "Connect your AI to Hypertask");
      assert.equal(creation.firstTaskPointerIndex, 0);
      assert.equal(h.assignments[0][2], 71);
    } else {
      assert.equal(h.tasks.length, 1);
      assert.equal(h.tasks[0].title, "Connect your AI to Hypertask");
      assert.equal(h.tasks[0].userId, 900);
      assert.deepEqual(h.markers, [{ firstTaskPointerTaskId: 600, firstTaskPointerSectionId: 10 }]);
      assert.equal(h.assignments[0][2], 600);
    }
  }
});

test("flag on seeds one concise starter card and points it at the user", async () => {
  const provisioned = onboardingHarness({ cleanStarterCard: true, sample: false });
  await provisioned.create();
  assert.equal(provisioned.tasks.length, 1);
  assert.deepEqual({ title: provisioned.tasks[0].title, description: provisioned.tasks[0].description }, CLEAN_STARTER_CARD);
  assert.equal(provisioned.tasks[0].sectionId, 10);
  assert.equal(provisioned.tasks[0].userId, 900);
  assert.deepEqual(provisioned.markers, [{ firstTaskPointerTaskId: 600, firstTaskPointerSectionId: 10 }]);
  assert.equal(provisioned.assignments.length, 1);
  assert.equal(provisioned.assignments[0][1], 2343);
  assert.equal(provisioned.assignments[0][2], 600);

  const manifest = onboardingHarness({ cleanStarterCard: true, sample: true });
  await manifest.create();
  assert.equal(manifest.manifests.length, 1);
  const { manifest: boardManifest, creation } = manifest.manifests[0];
  assert.equal(boardManifest.tasks.length, 1);
  assert.deepEqual({ title: boardManifest.tasks[0].title, description: boardManifest.tasks[0].description }, CLEAN_STARTER_CARD);
  assert.deepEqual(boardManifest.tasks.map((task) => task.sectionIndex), [0]);
  assert.equal(creation.firstTaskPointerIndex, 0);
  assert.equal(manifest.assignments[0][2], 71);
});
