const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const sections = [
  { section_title: "Todo", isDone: null },
  { section_title: "Verified", isDone: true },
  { section_title: "Done", isDone: null },
  { section_title: "Live", isDone: false },
];
const labels = [{ id: "bug-id", value: "Bug" }, { id: "blank-id", value: null }];

async function prepareWriter({ loadProject, boardLabels = labels }) {
  const reads = { project: [], section: [], label: [], task: [] };
  const errors = [];
  const editorPrompts = loadModule("src/app/api/ai/_lib/editorAiPrompts.ts");
  const writer = loadModule("src/app/api/ai/_lib/taskWriterRun.ts", {
    "@/lib/prisma": { default: {
      project: { findFirst: async (query) => {
        if (!query.select.title) return { id: 15 };
        reads.project.push(query);
        return loadProject();
      } },
      section: { findMany: async (query) => { reads.section.push(query); return sections; } },
      label: { findMany: async (query) => { reads.label.push(query); return boardLabels; } },
      task: { findMany: async (query) => {
        reads.task.push(query);
        return [{ projectId: 15, uniqueIndex: 3, ticketNumber: "HTPR-3", title: "Shipped ticket", description: "Example body", section: "Done" }];
      } },
      taskTemplate: { findMany: async () => [] },
      customField: { findMany: async () => [] },
      aI_Custom_Instructions: { findFirst: async () => null },
    } },
    "@/lib/systemModelLadder": { isAiFeatureEnabled: () => true },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}), taskWriteAccessWhere: () => ({}) },
    "@/utils/controllers/turbopuffer/turbopufferHelper": { searchTasks: async () => [] },
    "@/lib/ai/jevDuplicateHint": { jevDuplicateHint: async () => "" },
    "@/lib/rag/authorizeIndexedRows": { authorizeIndexedRows: async (taskRows, commentRows) => ({ taskRows, commentRows }) },
    "@/app/api/ai/_lib/customInstructions": { loadCustomInstructionText: async () => "" },
    "@/app/api/ai/_lib/editorAi": {
      ...editorPrompts,
      selectTaskWriterModel: async () => ({ modelId: "writer-model" }),
      retrieveTaskWriterContext: async () => "",
      createDocumentAttachmentSummary: () => "",
      createTaskWriterUserContent: (input) => input,
      extractImgSrcs: () => new Set(),
    },
    "@/app/api/ai/_lib/providerGate": { getProjectTeamProviderContext: async () => ({ settings: {} }) },
    "@/app/api/ai/_lib/promptCache": { cachedInstructionsForUser: async (_userId, { fixed, suffix }) => fixed + suffix },
    "@/app/api/ai/_lib/skills": { resolveSkills: async (text) => ({ cleanedText: text, skills: [], systemPromptAddition: "" }) },
    "@/app/api/ai/_lib/currentTaskContext": { loadCurrentTaskContext: async () => "", resolveAiUsageTaskId: async () => null },
  }, { globals: { console: { ...console, error: (...args) => errors.push(args) } } });
  const body = writer.taskWriterRequestSchema.parse({ projectId: 15, PROMPT: "Fix saving", aiMode: "AiTaskWriter" });
  const run = await writer.prepareTaskWriterRun(body, 7);
  return { reads, errors, prompt: run.messages[0].content };
}

const board = () => ({ title: "Board", description: "About", section: sections });

test("task writer builds board context from one project read and the loaded labels", async () => {
  const { reads, errors, prompt } = await prepareWriter({ loadProject: board });
  assert.equal(reads.project.length, 1);
  assert.equal(reads.label.length, 1);
  assert.equal(reads.section.length, 0);
  assert.equal("labels" in reads.project[0].select, false);
  assert.deepEqual(reads.project[0].select.section.select, { section_title: true, isDone: true });
  assert.deepEqual(reads.task[0].where.section, { in: ["Verified", "Done"] });
  assert.match(prompt, /projectTitle:Board/);
  assert.match(prompt, /columns:Todo \| Verified \| Done \| Live/);
  assert.match(prompt, /labels:.*bug-id.*Bug/);
  assert.match(prompt, /<STYLE_EXAMPLES>[\s\S]*Shipped ticket[\s\S]*<\/STYLE_EXAMPLES>/);
  assert.deepEqual(errors, []);
});

test("board context matches a project row that still carries its own labels", async () => {
  const reused = await prepareWriter({ loadProject: board });
  const duplicated = await prepareWriter({ loadProject: () => ({ ...board(), labels }) });
  assert.equal(reused.prompt, duplicated.prompt);
});

test("a board without labels or columns needs no second read", async () => {
  const { reads, prompt } = await prepareWriter({ loadProject: () => ({ ...board(), section: [] }), boardLabels: [] });
  assert.equal(reads.section.length, 0);
  assert.equal(reads.task.length, 0);
  assert.match(prompt, /<BOARD_VOCABULARY>\nprojectTitle:Board\nprojectDescription:About\n<\/BOARD_VOCABULARY>/);
  assert.doesNotMatch(prompt, /Shipped ticket/);
});

for (const [name, loadProject, errorCount] of [
  ["returns null", () => null, 0],
  ["fails", () => { throw new Error("project read failed"); }, 1],
]) {
  test(`style examples load their own columns when the project read ${name}`, async () => {
    const { reads, errors, prompt } = await prepareWriter({ loadProject });
    assert.equal(reads.section.length, 1);
    assert.deepEqual(reads.section[0].where, { projectId: 15, deleted: false });
    assert.deepEqual(reads.task[0].where.section, { in: ["Verified", "Done"] });
    assert.match(prompt, /Shipped ticket/);
    assert.doesNotMatch(prompt, /projectTitle:/);
    assert.equal(errors.length, errorCount);
  });
}
