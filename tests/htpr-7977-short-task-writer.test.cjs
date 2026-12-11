const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { loadModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
const load = require("jiti")(__filename, {
  interopDefault: true, alias: { "@": path.join(root, "src") }, fsCache: false,
});
const keys = load(path.join(root, "src/lib/flags/keys.ts"));
const editorPrompts = load(path.join(root, "src/app/api/ai/_lib/editorAiPrompts.ts"));
const taskPrompts = load(path.join(root, "src/app/api/ai/_lib/taskWriterPrompt.ts"));
const research = load(path.join(root, "src/app/api/ai/_lib/taskWriterBoardResearch.ts"));
const registry = load(path.join(root, "src/lib/ai/prompts/registry.ts"));
const shortRule = registry.renderPrompt("task-writer-short-style-rule");

async function prepare({ aiMode = "AiTaskWriter", boardRules = "BOARD_RULES_SENTINEL", templates = [], note = "Fix the login button" }) {
  const checks = [];
  const stubs = {
    "@/lib/flags": { ...keys, isFeatureEnabled: async (key, userId) => {
      checks.push([key, userId]);
      return false;
    } },
    "@/lib/ai/prompts/registry": registry,
    "@/app/api/ai/_lib/promptCache": { cachedInstructionsForUser: async (_userId, { fixed, suffix }) => fixed + suffix },
    "@/lib/prisma": { __esModule: true, default: {
      project: { findFirst: async () => ({ id: 15, title: "Board", section: [], labels: [] }) },
      section: { findMany: async () => [] },
      taskTemplate: { findMany: async () => templates },
      customField: { findMany: async () => [] },
      label: { findMany: async () => [] },
      aI_Custom_Instructions: { findFirst: async () => null },
    } },
    "@/lib/systemModelLadder": { isAiFeatureEnabled: () => true },
    "@/lib/doneColumns": { doneColumnTitles: () => new Set() },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}), taskWriteAccessWhere: () => ({}) },
    "@/utils/controllers/turbopuffer/turbopufferHelper": { searchTasks: async () => [] },
    "@/lib/rag/authorizeIndexedRows": { authorizeIndexedRows: async () => ({ taskRows: [] }) },
    "@/app/api/ai/_lib/editorAi": { ...editorPrompts,
      selectTaskWriterModel: async () => ({ modelId: "writer-fixture" }),
      retrieveTaskWriterContext: async () => "",
      createDocumentAttachmentSummary: () => "",
      createTaskWriterUserContent: (input) => input,
      extractImgSrcs: () => new Set(),
    },
    "@/app/api/ai/_lib/taskWriterPrompt": taskPrompts,
    "@/app/api/ai/_lib/taskWriterBoardResearch": research,
    "@/app/api/ai/_lib/boardTemplateContext": load(path.join(root, "src/app/api/ai/_lib/boardTemplateContext.ts")),
    "@/app/api/ai/_lib/providerGate": { getProjectTeamProviderContext: async () => ({ settings: {} }) },
    "@/app/api/ai/_lib/skills": { resolveSkills: async (text) => ({ cleanedText: text, skills: [], systemPromptAddition: "" }) },
    "@/app/api/ai/_lib/currentTaskContext": { loadCurrentTaskContext: async () => "", resolveAiUsageTaskId: async () => null },
  };
  const { taskWriterRequestSchema, prepareTaskWriterRun } = loadModule("src/app/api/ai/_lib/taskWriterRun.ts", stubs);
  const body = taskWriterRequestSchema.parse({ projectId: 15, PROMPT: note, customInstructions: boardRules, aiMode });
  return { run: await prepareTaskWriterRun(body, 985), checks };
}

test("the writer prompt always ends with the short task-writer rule", async () => {
  const { run, checks } = await prepare({});
  assert.ok(run.instructions.endsWith(shortRule));
  assert.equal(run.instructions.split(shortRule).length, 2);
  assert.match(run.messages[0].content, /BOARD_RULES_SENTINEL/);
  assert.match(run.messages[0].content, /Fix the login button/); assert.ok(checks.length > 0);
});

test("A/B board instructions and templates stay in the user message beside the two-condition rule", async () => {
  const options = {
    boardRules: "A/B tests use Problem, Hypothesis, Control, Variations, Requirements, ICE assessment, Suggested metrics and Related.",
    templates: [{ name: "A/B test", title: "[Web] Test CTA ICE 21/30", descriptionHtml: "<h2>Hypothesis</h2><h2>Control</h2><h2>Variations</h2><h2>ICE assessment</h2>" }],
    note: "A/B test: compare the current CTA with a proposed shorter one. Preserve the current page copy.",
  };
  const { run } = await prepare(options);
  assert.match(run.messages[0].content, /BOARD_TEMPLATES/); assert.match(run.messages[0].content, /A\/B test/); assert.match(run.messages[0].content, /ICE assessment/);
  assert.match(run.instructions, /only when BOTH conditions hold/); assert.match(run.instructions, /board instructions or a matching template explicitly request that layout/);
  assert.match(run.instructions, /under 240 visible words/); assert.match(run.instructions, /source-grounded Control, numbered variations/); assert.match(run.instructions, /A bug or feature on an experiment board is still not an A\/B test/);
});

test("WriteWithAI keeps its exact instructions and never gets the short task-writer rule", async () => {
  const { run } = await prepare({ aiMode: "WriteWithAI" }); assert.doesNotMatch(run.instructions, /TASK-SPECIFIC STRUCTURE AND LENGTH/);
});
