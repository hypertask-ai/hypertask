const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const test = require("node:test");

const preferenceReads = [];
const featureFlagChecks = [];
let autoTaskDescriptionsEnabled = true;
let autoDescriptionSuggestions = true;
let preferenceFetchMode = "existing";
const afterGate = new Error("continued after auto-description preference gate");

const stubs = {};

function stubModule(relativePath, exports) {
  stubs[relativePath.replace(/^src\//, "@/").replace(/\.tsx?$/, "")] = exports;
}

stubModule("src/app/api/ai/_lib/editorAi.ts", {});
stubModule("src/app/api/ai/_lib/currentTaskContext.ts", {});
stubModule("src/app/api/ai/_lib/taskWriterPrompt.ts", {});
stubModule("src/app/api/ai/_lib/skills.ts", {});
stubModule("src/app/api/ai/_lib/providerGate.ts", {
  getProjectTeamProviderContext: async () => {
    throw afterGate;
  },
});
stubModule("src/lib/systemModelLadder.ts", {});
stubModule("src/lib/flags.ts", {
  AUTO_TASK_DESCRIPTIONS_FLAG: "htpr-6177-auto-task-descriptions",
  isFeatureEnabled: async (key, userId) => {
    featureFlagChecks.push({ key, userId });
    return autoTaskDescriptionsEnabled;
  },
});
stubModule("src/lib/prisma.ts", {
  default: {
    project: {
      findFirst: async () => ({ id: 15 }),
    },
    userSetting: {
      findUnique: async (args) => {
        if (Object.keys(args.select ?? {}).length === 1) {
          preferenceReads.push(args);
          return { autoDescriptionSuggestions };
        }
        if (preferenceFetchMode === "error") {
          throw new Error("preference read failed");
        }
        if (preferenceFetchMode === "missing") return null;
        return { autoDescriptionSuggestions };
      },
    },
  },
});
stubModule("src/lib/redis.ts", {
  getRedis: async () => ({
    get: async () => null,
    setex: async () => undefined,
  }),
});
stubModule("src/utils/controllers/projects/getAllIncludes.ts", {
  projectContentAccessWhere: (userId) => ({ ownerId: userId }),
});
stubModule("src/app/api/ai/_lib/boardTemplateContext.ts", {
  BOARD_TEMPLATE_LIMIT: 10,
});

const {
  AutoDescriptionSuggestionsDisabledError,
  prepareTaskWriterRun,
  taskWriterRequestSchema,
} = loadModule("src/app/api/ai/_lib/taskWriterRun.ts", stubs);
const { fetchUserPreferenceController } = loadModule("src/utils/controllers/users/fetch_preferences.ts", stubs);

function request(requestKind) {
  return taskWriterRequestSchema.parse({
    projectId: 15,
    PROMPT: "Draft a description",
    requestKind,
  });
}

test.beforeEach(() => {
  preferenceReads.length = 0;
  featureFlagChecks.length = 0;
  autoTaskDescriptionsEnabled = true;
  autoDescriptionSuggestions = true;
  preferenceFetchMode = "existing";
});

test("legacy automatic task-writer requests remain disabled before flags or preferences are read", async () => {
  await assert.rejects(
    prepareTaskWriterRun(request("auto-description"), 6),
    AutoDescriptionSuggestionsDisabledError,
  );
  assert.deepEqual(featureFlagChecks, []);
  assert.deepEqual(preferenceReads, []);
});

test("manual task-writer requests ignore the automatic description controls", async () => {
  autoDescriptionSuggestions = false;

  await assert.rejects(
    prepareTaskWriterRun(request("manual"), 6),
    (error) => error === afterGate,
  );
  assert.deepEqual(preferenceReads, []);
});

test("new users receive an enabled auto-description preference fallback", async () => {
  preferenceFetchMode = "missing";

  const result = await fetchUserPreferenceController(6);

  assert.equal(result.status, 404);
  assert.equal(result.res.autoDescriptionSuggestions, true);
});

test("failed preference reads retain the auto-description fallback", async () => {
  preferenceFetchMode = "error";

  const result = await fetchUserPreferenceController(6);

  assert.equal(result.status, 500);
  assert.equal(result.res.autoDescriptionSuggestions, true);
});

test("manual task-writer requests ignore the auto-description feature flag", async () => {
  autoTaskDescriptionsEnabled = false;

  await assert.rejects(
    prepareTaskWriterRun(request("manual"), 42),
    (error) => error === afterGate,
  );
  assert.deepEqual(featureFlagChecks, []);
});
