const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: nextTurn } = require("node:timers/promises");
const { loadModule } = require("./helpers/loadModule.cjs");

const EMPTY_TARGET = { title: "", description: "", description_: { content: "" } };
const PRE_GATE_READS = ["project", "target", "team"];
const SETUP_READS = ["customFields", "labels", "model", "skills"];

const rejecting = (message) => () => { throw new Error(message); };

function harness(overrides = {}) {
  const started = [];
  const queries = {};
  const gates = {};
  const results = {
    target: () => EMPTY_TARGET,
    project: () => ({ id: 15 }),
    team: () => ({ projectId: 15, teamId: null, settings: {} }),
    model: () => ({ modelId: "writer-model" }),
    labels: () => [],
    customFields: () => [],
    skills: () => ({ cleanedText: "Fix saving", skills: [], systemPromptAddition: "" }),
    search: () => [],
    ...overrides.results,
  };
  const read = (name) => async (query) => {
    started.push(name);
    queries[name] = query;
    await gates[name];
    return results[name]();
  };
  const boardProject = { title: "Board", description: "", section: [] };
  const readProject = read("project");
  const writer = loadModule("src/app/api/ai/_lib/taskWriterRun.ts", {
    "@/lib/prisma": { default: {
      task: { findFirst: read("target"), findMany: async () => [] },
      project: { findFirst: async (query) => query.select.title ? boardProject : readProject(query) },
      label: { findMany: read("labels") },
      customField: { findMany: read("customFields") },
      section: { findMany: async () => [] },
      taskTemplate: { findMany: async () => [] },
    } },
    "@/lib/systemModelLadder": { isAiFeatureEnabled: () => overrides.featureEnabled ?? true },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}), taskWriteAccessWhere: () => ({ writer: true }) },
    "@/utils/controllers/turbopuffer/turbopufferHelper": { searchTasks: read("search") },
    "@/lib/ai/jevDuplicateHint": { jevDuplicateHint: async () => "" },
    "@/lib/rag/authorizeIndexedRows": { authorizeIndexedRows: async (taskRows, commentRows) => ({ taskRows, commentRows }) },
    "@/app/api/ai/_lib/customInstructions": { loadCustomInstructionText: async () => "" },
    "@/app/api/ai/_lib/editorAi": {
      ...loadModule("src/app/api/ai/_lib/editorAiPrompts.ts"),
      selectTaskWriterModel: read("model"),
      retrieveTaskWriterContext: async () => "",
      createDocumentAttachmentSummary: () => "",
      createTaskWriterUserContent: (input) => input,
      extractImgSrcs: () => new Set(),
    },
    "@/app/api/ai/_lib/providerGate": { getProjectTeamProviderContext: read("team") },
    "@/app/api/ai/_lib/promptCache": { cachedInstructionsForUser: async (_userId, { fixed, suffix }) => fixed + suffix },
    "@/app/api/ai/_lib/skills": { resolveSkills: read("skills") },
    "@/app/api/ai/_lib/currentTaskContext": { loadCurrentTaskContext: async () => "", resolveAiUsageTaskId: async () => null },
  });
  const hold = (names) => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    for (const name of names) gates[name] = gate;
    return release;
  };
  const run = (fields = {}) => writer.prepareTaskWriterRun(writer.taskWriterRequestSchema.parse({
    projectId: 15, PROMPT: "Fix saving", requestKind: "compose-task", existingTaskId: 52, ...fields,
  }), 7);
  return { writer, started, queries, hold, run };
}

test("the compose target read selects only the fields the empty check needs", async () => {
  const h = harness();
  await h.run();
  assert.deepEqual(h.queries.target, {
    relationLoadStrategy: "join",
    where: { id: 52, projectId: 15, status: "Normal", project: { writer: true } },
    select: { title: true, description: true, description_: { select: { content: true } } },
  });
});

for (const [stage, names] of [["access and team", PRE_GATE_READS], ["model and board setup", SETUP_READS]]) {
  test(`${stage} reads start together before any of them settles`, async () => {
    const h = harness();
    const release = h.hold(names);
    const pending = h.run();
    await nextTurn();
    const startedWhileHeld = h.started.filter((name) => names.includes(name)).sort();
    const searchedWhileHeld = h.started.includes("search");
    release();
    assert.equal((await pending).selected.modelId, "writer-model");
    assert.deepEqual(startedWhileHeld, names);
    assert.equal(searchedWhileHeld, false);
  });
}

for (const [name, options, fields] of [
  ["a filled target over a failed project read", { results: { target: () => ({ ...EMPTY_TARGET, title: "Filled" }), project: rejecting("project read failed") } }],
  ["a denied project over a failed team read", { results: { project: () => null, team: rejecting("team read failed") } }],
  ["a denied project over a disabled feature", { results: { project: () => null }, featureEnabled: false }],
  ["a denied project over auto-description", { results: { project: () => null } }, { requestKind: "auto-description", existingTaskId: undefined }],
]) {
  test(`access errors win: ${name}`, async () => {
    const h = harness(options);
    await assert.rejects(h.run(fields), h.writer.ProjectAccessError);
    assert.equal(h.started.includes("model"), false);
  });
}

test("auto-description stays disabled without loading team context", async () => {
  const h = harness();
  await assert.rejects(h.run({ requestKind: "auto-description", existingTaskId: undefined }), h.writer.AutoDescriptionSuggestionsDisabledError);
  assert.deepEqual(h.started, ["project"]);
});

test("a disabled feature stops an allowed project before model selection", async () => {
  const h = harness({ featureEnabled: false });
  await assert.rejects(h.run(), h.writer.AiFeatureDisabledError);
  assert.deepEqual([...h.started].sort(), PRE_GATE_READS);
});

test("a model selection error wins over earlier board and skill failures", async () => {
  const h = harness({ results: {
    model: rejecting("allowance used up"),
    labels: rejecting("labels failed"),
    customFields: rejecting("fields failed"),
    skills: rejecting("skills failed"),
  } });
  const release = h.hold(["model"]);
  const refused = assert.rejects(h.run(), { message: "allowance used up" });
  await nextTurn();
  release();
  await refused;
  assert.equal(h.started.includes("search"), false);
});
