const { withStubs } = require("./helpers/stub-map.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");
const ai = require("ai");
const { z } = require("zod");
const root = path.resolve(__dirname, "..");
const load = require("jiti")(__filename, { alias: { "@": path.join(root, "src") }, interopDefault: true, fsCache: false });
const keys = load(path.join(root, "src/lib/flags/keys.ts"));
const schemas = load(path.join(root, "src/lib/ai/tools/schemas.ts"));
const constants = load(path.join(root, "src/lib/constants/constants.ts"));
const properties = load(path.join(root, "src/app/api/ai/_lib/taskWriterProperties.ts"));
const brainLabels = load(path.join(root, "src/lib/ai/taskWriterBrainLabels.ts"));
const duplicateGuard = load(path.join(root, "src/lib/ai/taskWriterDuplicateGuard.ts"));
const { toStoredHtml } = load(path.join(root, "src/utils/helperFunctions/toStoredHtml.ts"));
const output = '<h1 id="ai-generated-task-title">Writer title</h1><p>Writer body.</p><p id="ai-generated-task-properties"><span id="ai-generated-task-priority">2</span><span id="ai-generated-task-estimate">3</span></p>';
const flag = "htpr-7513-writer-project-labels";
const brainFlag = "htpr-9010-task-writer-brain-tag";
const urgencyFlag = "htpr-9009-writer-urgency";
const urgency = load(path.join(root, "src/lib/ai/taskWriterUrgency.ts"));
const boardLabels = [{ id: "multiprompt-id", value: "Multiprompt" }, { id: "wazig-id", value: "Wazig" }, { id: "bug-id", value: "Bug" }];
const labelMarker = (ids) => `<span id="ai-generated-task-tags" style="display:none">${ids.join(",")}</span>`;
const fields = [{ id: "score-field", name: "ICE", type: "Number", options: null }];
const marker = (value) => `<span id="ai-generated-task-custom-fields" style="display:none">${JSON.stringify(value)}</span>`;
const optionalModule = (file) => fs.existsSync(path.join(root, file)) ? load(path.join(root, file)) : {};
const fieldTools = () => optionalModule("src/lib/ai/taskWriterCustomFields.ts");
const plain = (value) => JSON.parse(JSON.stringify(value));

function moduleWithStubs(file, stubs) {
  if (!("@/lib/auth/agentScope" in stubs)) stubs = withStubs({ "@/lib/auth/agentScope": require("./helpers/agent-board-scope.cjs").enforcedScope }, stubs);
  const filename = path.join(root, file);
  const code = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loadedModule = { exports: {} };
  vm.runInNewContext(code, {
    module: loadedModule, exports: loadedModule.exports, Error, Date, AbortController, Response, Headers, ReadableStream, TextEncoder, TextDecoder, DOMParser: new (require("jsdom").JSDOM)("").window.DOMParser, fetch: (...args) => global.fetch(...args), performance,
    console: { log() {}, info() {}, warn() {}, error() {} },
    require: (id) => {
      if (id in stubs) return stubs[id];
      if (id === "@/app/api/ai/_lib/aiErrorReport") return moduleWithStubs("src/app/api/ai/_lib/aiErrorReport.ts", stubs);
      if (id === "@/lib/api/errorMessage") return moduleWithStubs("src/lib/api/errorMessage.ts", {});
      if (id === "@/lib/planLimits") return { isPlanLimitReachedError: () => false, isPlanLimitsEnabled: async () => false };
      if (id === "@/lib/storage/verifyTaskAttachmentLinks") return { verifyTaskAttachmentLinks: async () => new Map() };
      if (id === "@/lib/net/downloadWithoutBrotli") return { downloadWithoutBrotli: undefined };
      if (id === "@/app/api/ai/_lib/skillAccess") return { AccountSkillAccessError: class extends Error {} };
      if (id === "@/lib/auth/agentScope") return require("./helpers/agent-board-scope.cjs").enforcedScope;
      if (["@/lib/ai/taskWriterSkills", "./taskWriterSkills"].includes(id)) return load(path.join(root, "src/lib/ai/taskWriterSkills.ts"));
      if (id === "@/lib/media/inlineAgentImages.server") return { inlineAgentImagesForUser: async (html) => html, hostInlineScreenshots: async (shots) => shots };
      if (id === "@/lib/media/inlineAgentImages") return load(path.join(root, "src/lib/media/inlineAgentImages.ts"));
      if (id === "@/lib/ai/prompts/registry") return load(path.join(root, "src/lib/ai/prompts/registry.ts"));
      if (["@/lib/ai/taskWriterCustomFields", "./taskWriterCustomFields"].includes(id)) return fieldTools();
      if (id.startsWith("@/") || id.startsWith("./")) throw new Error(`Unstubbed dependency ${id} in ${file}`);
      return require(id);
    },
  }, { filename });
  return loadedModule.exports;
}

function harness(options = {}) {
  const labelsOnBoard = options.boardLabels ?? boardLabels;
  const saved = [], calls = [], usage = [], selections = [], confirmations = [], retrieval = [], reports = [], labelSaves = [], labelCreates = [];
  const instructionLoads = [], fieldLoads = [], fieldSaves = [], checks = [], writerResponses = [];
  let active = 0, maxActive = 0;
  const signal = options.controller?.signal;
  let existingLabels = options.existingLabels ?? [];
  const model = {
    specificationVersion: "v4", provider: "fixture", modelId: "writer-model", supportedUrls: {},
    async doStream(params) {
      const result = await this.doGenerate(params);
      return { stream: new ReadableStream({ start(controller) {
        controller.enqueue({ type: "text-start", id: "t" });
        controller.enqueue({ type: "text-delta", id: "t", delta: result.content[0].text });
        controller.enqueue({ type: "text-end", id: "t" });
        controller.enqueue({ type: "finish", finishReason: result.finishReason, usage: result.usage });
        controller.close();
      } }) };
    },
    async doGenerate(params) {
      calls.push(params);
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setImmediate(resolve));
      active -= 1;
      if (options.fail) throw new Error("Writer unavailable");
      options.onGenerate?.();
      return {
        content: [{ type: "text", text: params.responseFormat ? JSON.stringify({ tasks: options.tasks }) : options.output ?? output }],
        usage: { inputTokens: { total: 10 }, outputTokens: { total: 20 } },
        finishReason: { unified: "stop" },
      };
    },
  };
  const editor = {
    ...load(path.join(root, "src/app/api/ai/_lib/editorAiPrompts.ts")),
    selectTaskWriterModel: async (input) => {
      selections.push(plain(input));
      if (options.preparationError) throw options.preparationError;
      return { model, modelId: "writer-model", teamId: "team", usageProvider: "fixture", settings: {}, tools: undefined };
    },
    retrieveTaskWriterContext: async (args) => { retrieval.push(plain(args)); return ""; },
    createDocumentAttachmentSummary: () => "",
    createTaskWriterUserContent: (input) => input,
    extractImgSrcs: () => new Set(),
    filterOneImagePass: (text) => ({ emit: text }),
    errorMessage: (error) => error.message,
  };
  const prisma = {
    project: { findFirst: async ({ where }) => options.denied || where.id !== 15 ? null : ({ id: 15, title: "Own board", section: [], labels: labelsOnBoard }) },
    label: { findMany: async ({ where }) => where.projectId === 15 ? labelsOnBoard.filter((label) => !where.id || where.id.in.includes(label.id)) : [], create: async (value) => { labelCreates.push(value); throw new Error("Must not create labels"); } },
    aI_Custom_Instructions: { findFirst: async ({ where }) => { instructionLoads.push(where); return { customInstruction: where.projectId === 15 ? "OWN_INSTRUCTIONS_SENTINEL" : "FOREIGN_INSTRUCTIONS_SENTINEL" }; } },
    customField: { findMany: async ({ where }) => { fieldLoads.push(where); return where.projectId === 15 ? (options.noFields ? [] : fields) : [{ id: "foreign-field", name: "FOREIGN_FIELD", type: "Number" }]; } },
    section: { findMany: async () => [], findFirst: async () => options.badSection ? null : { id: 7 } },
    taskTemplate: { findMany: async () => [] },
    task: { findFirst: async () => ({ id: 52, projectId: 15, status: "Normal", title: "", description_: { content: "" } }) },
    taskLabel: { findMany: async () => existingLabels.map((labelId) => ({ labelId, label: labelsOnBoard.find((label) => label.id === labelId) })) },
    agent: { findFirst: async () => options.badAgent ? null : { id: "agent" } },
  };
  const run = moduleWithStubs("src/app/api/ai/_lib/taskWriterRun.ts", {
    "@/lib/rag/authorizeIndexedRows": { authorizeIndexedRows: async (taskRows, commentRows, principal) => {
      assert.equal(principal?.teamScope == null, true);
      return { taskRows, commentRows };
    } },
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@/lib/flags": { ...keys, isFeatureEnabled: async (key, userId) => {
      checks.push([key, userId]);
      return key === urgencyFlag ? options.urgency === true : key === flag ? options.labels !== false : key === brainFlag ? options.brain === true : key === keys.HTPR_7471_WRITER_BOARD_FORMAT_FLAG ? options.format !== false : [keys.HTPR_6929_COMPOSE_TASK_WRITER_FLAG, keys.HTPR_7060_TASK_WRITER_EMPTY_AND_RESEARCH_FLAG].includes(key);
    } },
    "@/lib/flags/keys": keys,
    "@/lib/ai/taskWriterBrainLabels": brainLabels,
    "@/lib/ai/taskWriterUrgency": urgency,
    "@/app/api/ai/_lib/customInstructions": moduleWithStubs("src/app/api/ai/_lib/customInstructions.ts", new Proxy({ "@/lib/prisma": { __esModule: true, default: prisma }, "ai": ai }, { has: () => true, get: (target, id) => target[id] ?? {} })),
    "@/lib/ai/prompts/registry": load(path.join(root, "src/lib/ai/prompts/registry.ts")),
    "@/lib/systemModelLadder": { isAiFeatureEnabled: () => !options.featureDisabled },
    "@/lib/doneColumns": { doneColumnTitles: () => new Set() },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}), taskWriteAccessWhere: () => ({}) },
    "@/lib/ai/composeTaskTarget": load(path.join(root, "src/lib/ai/composeTaskTarget.ts")),
    "@/lib/ai/taskWriterDueDate": {},
    "@/utils/controllers/turbopuffer/turbopufferHelper": { searchTasks: async () => [] },
    "@/app/api/ai/_lib/editorAi": editor,
    "@/app/api/ai/_lib/taskWriterPrompt": load(path.join(root, "src/app/api/ai/_lib/taskWriterPrompt.ts")),
    "@/app/api/ai/_lib/taskWriterBoardResearch": load(path.join(root, "src/app/api/ai/_lib/taskWriterBoardResearch.ts")),
    "@/app/api/ai/_lib/boardTemplateContext": { BOARD_TEMPLATE_LIMIT: 10 },
    "@/app/api/ai/_lib/providerGate": { getProjectTeamProviderContext: async () => ({ settings: {} }) },
    "@/app/api/ai/_lib/promptCache": { cachedInstructionsForUser: async (_id, args) => args.fixed + args.suffix },
    "@/app/api/ai/_lib/skills": { resolveSkills: async (text) => ({ cleanedText: text, skills: [], systemPromptAddition: "" }) },
    "@/app/api/ai/_lib/currentTaskContext": { loadCurrentTaskContext: async () => "", resolveAiUsageTaskId: async () => null },
  });
  const draft = moduleWithStubs("src/app/api/ai/_lib/taskWriterDraft.ts", {
    ai,
    "./modelProvider": { configureAiModelUsage: (_model, record) => usage.push(plain(record)) },
    "./editorAi": editor,
    "./taskWriterRun": run,
    "./taskWriterProperties": properties,
    "@/lib/ai/taskWriterDuplicateGuard": duplicateGuard,
  });
  const errors = { errorMessage: (error) => error.message };
  const execution = moduleWithStubs("src/lib/ai/tools/execution.ts", {
    "@/lib/mcp/tasks/agentMutationLeaseAdoption": {},
    "@/lib/ai/tools/readAgentGate": { refuseReadAgentToolCall: async () => null },
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@/lib/mcp/tasks/resolveTask": {},
    "@/app/api/ai/chat/stream/bulkTools": {},
    "@/lib/ai/chatStream/errors": errors,
  });
  const create = moduleWithStubs("src/lib/ai/tools/createTask.ts", {
    "@/lib/ai/taskWriterDuplicateGuard": duplicateGuard,
    "@/utils/helperFunctions/escapeHtml": load(path.join(root, "src/utils/helperFunctions/escapeHtml.ts")),
    "./updateOneTask": { createTaskUpdater: (_context, input) => async ({ task_id }) => {
      const row = Object.assign(saved[task_id - 1], { title: input.title, description: input.description,
        priorityIndex: constants.PriorityConstants.find((p) => p.Priority_Value === input.priority).priority_index, estimateIndex: input.estimate,
        labels: [...(saved[task_id - 1].labels ?? []), ...(input.add_labels ?? [])] });
      return { success: true, task: { id: task_id, ...row }, url: `/detail/project-${row.projectId}/${task_id}` };
    } },
    ai,
    "@/app/api/ai/chat/stream/bulkTools": { buildBulkOperationKey: (kind, tasks) => JSON.stringify([kind, tasks]) },
    "@/lib/ai/bulkConfirmation": { requireCrossMessageConfirmation: async (args) => { confirmations.push(args); return options.confirmed ? "execute" : "preview"; } },
    "@/lib/mcp/tasks/services": {
      validateProjectAccess: async (projectId, userId) => {
        assert.equal(userId, 985);
        return options.denied || projectId !== 15 ? { error: { message: "Not a board member" } }
          : { project: { uniqueIdentifier: "HTPR", teamId: "team" } };
      },
      getSectionForTask: async () => ({ section: { id: 7, section_title: "Inbox" } }),
      validateParentTask: async () => options.badParent ? { error: { message: "Invalid parent" } } : {},
      createTask: async (payload) => {
        if (options.saveDenied) throw new Error("Permission revoked");
        saved.push(plain(payload));
        return { id: saved.length, projectId: payload.projectId, uniqueIndex: saved.length, title: payload.title };
      },
    },
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@/lib/constants/constants": constants,
    "@/utils/controllers/getMemberAndOwnerForBoard": { __esModule: true, default: async () => [985, 42] },
    "@/utils/helperFunctions/toStoredHtml": { toStoredHtml },
    "@/lib/mcp/boards/links": { buildMcpTaskUrl: (id, index) => `/detail/project-${id}/${index}` },
    "@/lib/ai/tools/schemas": schemas,
    "@/lib/ai/tools/constants": { MAX_BULK_TOOL_TARGETS: 50 },
    "@/lib/ai/tools/execution": execution,
    "@/lib/ai/tools/helpers": { sanitizeForJson: plain, mapTaskToDetail: (task) => task },
    "@/lib/ai/chatStream/errors": errors,
    "@/utils/controllers/customFields": { saveWriterCustomFieldValues: async (taskId, values) => { for (const { fieldId, value } of values) fieldSaves.push(plain([fieldId, taskId, value])); } },
    "@/lib/flags": { isFeatureEnabled: async (key, userId) => { checks.push([key, userId]); return key === flag && options.labels !== false; } },
    "@/lib/flags/keys": keys,
    "@/app/api/ai/_lib/taskWriterDraft": draft,
    "@/app/api/ai/_lib/taskWriterRun": run,
    "@/utils/controllers/agents/boardMembers": { isAgentOnBoard: async () => !options.agentNotMember },
  });
  const context = {
    user: { id: 985 }, actingAgentId: options.agentId ?? null,
    sendStatus() {}, send: () => true, confirmationSessionId: "chat", bulkPreviewsIssued: new Set(),
    abortSignal: signal,
    ...(options.enabled === undefined ? {} : { chatTaskWriterEnabled: options.enabled }),
  };
  const tool = create.createCreateTaskTool(context).hypertask_create_task;
  const route = moduleWithStubs("src/app/api/mcp/ai/task-writer/route.ts", {
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (handler) => handler, validateMcpRouteAuth: async () => ({ user: context.user, agentId: context.actingAgentId }), checkMcpRouteRateLimit: async () => null },
    "@/lib/mcp/auth": { createUnauthorizedResponse: () => Response.json({}, { status: 401 }) },
    "@/lib/errors/reportError": { reportError: async (record) => reports.push(record) },
    "next/server": { NextResponse: { json: Response.json } },
    "@/app/api/ai/_lib/editorAi": editor,
    "@/app/api/ai/_lib/taskWriterRun": run,
    "@/app/api/ai/_lib/taskWriterDraft": draft,
  });
  const webRoute = moduleWithStubs("src/app/api/ai/task-writer/route.ts", {
    ai,
    "next/server": { NextResponse: { json: Response.json } },
    "@/lib/ai/taskWriterDueDate": load(path.join(root, "src/lib/ai/taskWriterDueDate.ts")),
    "@/lib/ai/taskWriterTicketType": load(path.join(root, "src/lib/ai/taskWriterTicketType.ts")),
    "@/lib/errors/reportError": { reportError: async () => {} },
    "@/app/api/ai/_lib/modelProvider": { configureAiModelUsage() {} },
    "@/app/api/ai/_lib/editorAi": { ...editor, SSE_HEADERS: { "content-type": "text/event-stream" }, sseFrame: () => "event: error", createSseErrorResponse: (error, status) => Response.json({ error }, { status }) },
    "@/lib/auth/desktopCliTokenUser": { getDesktopCliTokenUser: async () => null, logDesktopCliAuthorization() {} },
    "@/app/api/ai/_lib/requestUser": { getAiRequestUser: async () => ({ id: 985 }) },
    "@/app/api/ai/_lib/taskWriterRun": run,
    "@/app/api/ai/_lib/taskWriterProperties": properties,
  });
  const saveRoute = moduleWithStubs("src/lib/api/task-writes/create-global.ts", {
    "@/utils/controllers/tasks/parentTaskAccess": {},
    "@/app/api/ai/_lib/taskWriterProperties": properties,
    "@/utils/controllers/tasks/single": { updateTaskSingle: async (body) => { saved.push(plain(body)); return { status: 200, json: { ...body, projectId: 15, uniqueIndex: 52 } }; } },
    "@/lib/realtime/server": { broadcastBoardChange: async () => {}, broadcastTaskChange: async () => {} },
    "@/lib/mcp/tasks/services": { mutateTaskLabels: async (taskId, projectId, changes) => {
      assert.equal(projectId, 15);
      if (!existingLabels.some((id) => changes.skipIfPresent.includes(id))) {
        existingLabels = [...new Set([...existingLabels, ...changes.add])];
        labelSaves.push(changes.add.map((labelId) => ({ taskId, labelId })));
      }
    } },
    "@/lib/ai/taskWriterDueDate": {},
    "@/lib/flags/keys": keys,
    "@/lib/ai/taskWriterBrainLabels": brainLabels,
    "next/server": { NextResponse: { json: Response.json } },
    "better-auth/cookies": { parseCookies: () => new Map() },
    "@prisma/client": { Prisma: { PrismaClientKnownRequestError: class extends Error {} } },
    "@/lib/ai/composeTaskTarget": load(path.join(root, "src/lib/ai/composeTaskTarget.ts")),
    "@/lib/flags": { ...keys, isFeatureEnabled: async (key, userId) => { checks.push([key, userId]); return key === flag ? options.labels !== false : key === brainFlag ? options.brain === true : key === keys.HTPR_7471_WRITER_BOARD_FORMAT_FLAG ? options.format !== false : key === keys.HTPR_6929_COMPOSE_TASK_WRITER_FLAG; } },
    "@/lib/prisma": { default: { ...prisma, user: { findUnique: async () => ({ id: 985 }) } }, __esModule: true },
    "@/utils/controllers/customFields": { getCustomFieldsForProject: async (projectId) => { fieldLoads.push({ projectId }); return options.noFields ? [] : fields; }, saveWriterCustomFieldValues: async (taskId, values) => { for (const { fieldId, value } of values) fieldSaves.push(plain([fieldId, taskId, value])); } },
    "@/utils/controllers/tasks/getNextUniqueTaskIndex": { getNextUniqueTaskIndex: async () => 1 },
    "@/utils/generateRank": {},
    "@/lib/mcp/webhooks/taskEvents": { createTaskWithBoardWebhookOutbox: async (_db, _actor, create) => {
      const result = await create({ $executeRaw: async () => {}, section: { findFirst: async () => ({ id: 7, section_title: "Inbox" }) }, project: { findUnique: async () => ({ uniqueIdentifier: "OWN" }) }, taskLabel: { createMany: async ({ data }) => labelSaves.push(plain(data)), findMany: async () => [] }, task: { create: async ({ data }) => { saved.push(plain(data)); return { ...data, id: saved.length, description_: { content: data.description_.create.content } }; } } });
      return { result: result.result, boardWebhookDeliveryIds: [] };
    } },
    "@/lib/mcp/webhooks/outbox": { publishBoardWebhookDeliveries: async () => {} },
    "@/lib/agentWebhooks/outbox": { persistAgentTaskCreatedPending: async () => {} },
    "@/lib/telemetry/savedWork": { creationChannelFromHeader: () => "web" },
    "@/lib/auth/resolveActingAgent": { resolveActingAgent: () => ({ ok: true, agentId: null }) },
    "@/lib/auth/session": { verifySession: () => ({}) },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "@/utils/controllers/projects/archivedBoardTickets": { archivedBoardTicketRefusal: async () => null },
    "./create-global-effects": { schedulePostCreateWork() {} },
    "./route": { taskWriteRoute: ({ operation }) => async (request, session) => operation(await request.json(), session, request) },
  });
  const composer = moduleWithStubs("src/lib/ai/composeTask.ts", {
    "@/lib/media/browserRenderableImage": {},
    axios: { __esModule: true, default: { get: async () => ({ data: { sectionId: 7, section: "Inbox", ranking: "a" } }) } },
    "@/lib/constants/APIRouteConstants": { taskWriterRoute: "/writer" },
    "./taskWriterBoardContext": { buildTaskWriterRequestScope: (project) => ({ projectId: project.id }) },
    "@/lib/deriveCurrentBoardBilling": { deriveCurrentBoardBilling: () => ({}) },
    "@/utils/aiWriterUtils": load(path.join(root, "src/utils/aiWriterUtils.ts")),
    "@/utils/htmlEscape": load(path.join(root, "src/utils/htmlEscape.ts")),
    "./taskWriterMedia": { extractTaskWriterPromptMedia: html => ({ html, media: [] }), createTaskWriterMediaTokenFactory() {}, extractTaskWriterMedia: (html) => ({ html, media: [] }), restoreTaskWriterMedia: (html) => html, stripTaskWriterMediaTokens: (text) => text },
    "@/lib/createTaskAttachmentUploads": { bindCreateTaskUploads() {} },
    "@/utils/helperFunctions/Views/ViewsHelperFunctions": { getActiveFiltersFromProject: () => ({ addedFilters: ["labels"] }) },
    "@/utils/helperFunctions/Views/NewTaskViewDefaults": { getNewTaskViewDefaults: () => ({ tags: options.viewTags ?? [], assignees: [] }) },
    "@/lib/ai/taskWriterTicketType": load(path.join(root, "src/lib/ai/taskWriterTicketType.ts")),
    "@/utils/helperFunctions/describeTaskWriterFailure": {},
    "@/utils/api/global/apiHelpers/createTaskGloballycontroller": { __esModule: true, default: async (body) => {
      const response = await saveRoute.POST({ headers: new Headers(), json: async () => body }, { userId: 985 });
      const data = await response.json();
      return { error: response.status !== 200, resposne: data };
    } },
  });
  return { tool, saved, calls, usage, selections, confirmations, retrieval, reports, labelSaves, labelCreates, run, instructionLoads, fieldLoads, fieldSaves, checks, writerResponses,
    compose: async (extra = {}) => {
      const previousFetch = global.fetch, previousParser = global.DOMParser;
      global.DOMParser = new (require("jsdom").JSDOM)("").window.DOMParser;
      global.fetch = async (_url, args) => {
        const response = await webRoute.POST({ json: async () => JSON.parse(args.body) });
        writerResponses.push(await response.clone().text());
        return response;
      };
      try { return await composer.createComposedTask({ text: "Make this change", files: [], project: { id: 15, ai_custom_instructions: [{ customInstruction: "" }] }, userId: 985, ...extra }); }
      finally { global.fetch = previousFetch; global.DOMParser = previousParser; }
    },
    save: (body) => saveRoute.POST({ headers: new Headers(), json: async () => ({ projectId: 15, userId: 985, title: "T", description: "<p>B</p>", requestKind: "compose-task", ...body }) }, { userId: 985 }),
    get maxActive() { return maxActive; },
    execute: (input) => tool.execute(tool.inputSchema.parse(input)),
    post: (input) => route.POST({ json: async () => input }),
  };
}


const savedIds = (h, surface) => surface === "chat" ? h.saved.map((task) => task.labels) : h.saved.map((_, i) => h.labelSaves.flat().filter((entry) => entry.taskId === i + 1).map((entry) => entry.labelId));

for (const [name, id] of [["Multiprompt", "multiprompt-id"], ["Wazig", "wazig-id"]]) {
  test(`chat: ${name} project label survives the real writer and save path`, async () => {
    const h = harness({ enabled: true, output: output + labelMarker([id]) });
    const result = await h.execute({ project_id: 15, brief: `Fix ${name}; the other project is only a comparison` });
    assert.equal(result.success, true);
    assert.deepEqual(savedIds(h, "chat"), [[id]]);
    const prompt = JSON.stringify(h.calls[0].prompt);
    for (const label of boardLabels) { assert.ok(prompt.includes(label.id)); assert.ok(prompt.includes(label.value)); }
    assert.match(prompt, /project.*ticket is about/i);
    assert.match(prompt, /(?:unclear|ambiguous)/i);
    assert.deepEqual(h.labelCreates, []);
    assert.doesNotMatch(JSON.stringify(h.saved), /ai-generated-task-tags/);
  });
}
test("chat: unknown, foreign ids, invented names and duplicates are ignored", async () => {
  const h = harness({ enabled: true, output: output + labelMarker(["wazig-id", "foreign-id", "unknown", "Invented Project", "Multiprompt", "wazig-id"]) });
  assert.equal((await h.execute({ project_id: 15, brief: "Fix Wazig" })).success, true);
  assert.deepEqual(savedIds(h, "chat"), [["wazig-id"]]);
  assert.deepEqual(h.labelCreates, []);
});
test("chat: unclear project never falls back to the first label", async () => {
  const h = harness({ enabled: true, output: output + labelMarker(["Invented Project"]) });
  await h.execute({ project_id: 15, brief: "Fix something" });
  assert.equal(h.saved.length, 1);
  assert.deepEqual(savedIds(h, "chat"), [[]]);
  assert.deepEqual(h.labelCreates, []);
});
test("chat: explicit labels win over writer labels", async () => {
  const h = harness({ enabled: true, output: output + labelMarker(["wazig-id"]) });
  await h.execute({ project_id: 15, brief: "Fix Wazig", labels: ["multiprompt-id", "bug-id"] });
  assert.deepEqual(savedIds(h, "chat"), [["multiprompt-id", "bug-id"]]);
});
test("chat: label flag off keeps old label behavior including explicit choices", async () => {
  for (const explicit of [false, true]) {
    const h = harness({ enabled: true, labels: false, output: output + labelMarker(["wazig-id"]) });
    await h.execute({ project_id: 15, brief: "Fix Wazig", ...(explicit ? { labels: ["bug-id"] } : {}) });
    assert.deepEqual(savedIds(h, "chat"), [explicit ? ["bug-id"] : []]);
    assert.equal(h.saved.length, 1);
    assert.deepEqual(h.labelCreates, []);
    assert.doesNotMatch(JSON.stringify(h.calls[0].prompt), /wazig-id|multiprompt-id/);
  }
});

test("structured write: Multiprompt and Wazig tickets keep their own validated labels", async () => {
  const h = harness({ tasks: [
    { title: "Fix Multiprompt", description: "<p>Multiprompt body</p>", labelIds: ["multiprompt-id", "foreign-id", "multiprompt-id"] },
    { title: "Fix Wazig", description: "<p>Wazig body</p>", labelIds: ["wazig-id", "Invented", "unknown", "Multiprompt"] },
  ] });
  assert.equal((await h.compose()).writerFailed, false);
  assert.deepEqual(savedIds(h, "compose"), [["multiprompt-id"], ["wazig-id"]]);
  assert.deepEqual(h.labelCreates, []);
});

test("structured write: view-default tags win for every ticket; flag off ignores writer ids", async () => {
  const tasks = [
    { title: "Multiprompt", description: "<p>Body</p>", labelIds: ["multiprompt-id"] },
    { title: "Wazig", description: "<p>Body</p>", labelIds: ["wazig-id"] },
  ];
  for (const labels of [true, false]) {
    const h = harness({ tasks, labels, viewTags: [boardLabels[2]] });
    assert.equal((await h.compose({ viewProject: { id: 15 } })).writerFailed, false);
    assert.deepEqual(savedIds(h, "compose"), [["bug-id"], ["bug-id"]]);
    const bare = harness({ tasks, labels });
    assert.equal((await bare.compose()).writerFailed, false);
    assert.deepEqual(savedIds(bare, "compose"), labels ? [["multiprompt-id"], ["wazig-id"]] : [[], []]);
  }
});

test("compose save validates untrusted writer ids on the server and respects its own flag", async () => {
  for (const labels of [true, false]) {
    const h = harness({ labels });
    const response = await h.save({ writerLabelIds: ["wazig-id", "foreign-id", "unknown", "Invented", "Multiprompt", "wazig-id"] });
    assert.equal(response.status, 200);
    assert.deepEqual(savedIds(h, "compose"), [labels ? ["wazig-id"] : []]);
    assert.deepEqual(h.labelCreates, []);
  }
});

test("MCP drafts expose only validated ids; flag off leaves the old response", async () => {
  for (const labels of [true, false]) {
    const h = harness({ labels, output: output + labelMarker(["multiprompt-id", "foreign-id", "Invented"]) });
    const response = await h.post({ project_id: 15, prompt: "Fix Multiprompt" });
    assert.equal(response.status, 200);
    const draft = await response.json();
    assert.deepEqual(draft.labelIds, labels ? ["multiprompt-id"] : undefined);
    assert.doesNotMatch(draft.html, /ai-generated-task-tags/);
  }
});

test("bugfix flag has the requested rollout and small release risk", () => {
  const definition = optionalModule("src/lib/flags/definitions/htpr-7513-writer-project-labels.ts").default;
  assert.ok(definition);
  assert.equal(definition.key, flag);
  assert.equal(definition.kind, "bugfix");
  assert.equal(definition.shippedOn, "2026-10-21");
  assert.equal(definition.defaultMode, "EVERYONE");
  assert.equal(definition.releaseRisk.risk, "small");
  assert.equal(definition.releaseRisk.highRisk, undefined);
});


test("filling an empty Ctrl+J task saves writer labels but keeps existing user labels", async () => {
  for (const labels of [true, false]) {
    for (const existingLabels of [[], ["bug-id"]]) {
      const h = harness({ labels, existingLabels, tasks: [{ title: "Fix Wazig", description: "<p>Wazig body</p>", labelIds: ["wazig-id"] }] });
      const result = await h.compose({ existingTaskId: 52 });
      assert.equal(result.writerFailed, false);
      assert.equal(result.task.id, 52);
      assert.deepEqual(h.labelSaves.flat().map((entry) => entry.labelId), labels && !existingLabels.length ? ["wazig-id"] : []);
      if (labels && !existingLabels.length) assert.equal(result.task.taskLabels[0].labelId, "wazig-id");
    }
  }
});

const brainBoard = [...boardLabels, { id: "b-light", value: "brain-light" }, { id: "b-medium", value: "brain-medium" }, { id: "b-hard", value: "brain-hard" }, { id: "b-xhard", value: "brain-extra-hard" }];
const brainIds = new Set(["b-light", "b-medium", "b-hard", "b-xhard"]);
const brainOf = (ids) => ids.filter((id) => brainIds.has(id));
const sorted = (ids) => [...ids].sort();

test("brain labels: only the four brain names count, any case, and the default is brain-medium", () => {
  assert.equal(brainLabels.brainLabelsFromBoard(boardLabels), null);
  assert.equal(brainLabels.brainLabelsFromBoard([{ id: "x", value: "brain-urgent" }, { id: "y", value: null }]), null);
  const brain = brainLabels.brainLabelsFromBoard([...boardLabels, { id: "b-hard", value: " Brain-Hard " }, { id: "b-medium", value: "BRAIN-MEDIUM" }]);
  assert.deepEqual(sorted(brain.ids), ["b-hard", "b-medium"]);
  assert.equal(brain.defaultId, "b-medium");
  assert.equal(brainLabels.brainLabelsFromBoard([{ id: "b-hard", value: "brain-hard" }]).defaultId, null);
});

test("brain labels: exactly one brain label, other labels kept, nothing invented", () => {
  const brain = brainLabels.brainLabelsFromBoard(brainBoard);
  const enforce = (ids) => brainLabels.enforceBrainLabel(ids, brain);
  assert.deepEqual(enforce([]), ["b-medium"]);
  assert.deepEqual(enforce(["wazig-id"]), ["wazig-id", "b-medium"]);
  assert.deepEqual(enforce(["b-hard", "wazig-id"]), ["wazig-id", "b-hard"]);
  assert.deepEqual(enforce(["b-light", "b-hard", "b-xhard"]), ["b-light"]);
  assert.deepEqual(enforce(["wazig-id", "wazig-id"]), ["wazig-id", "b-medium"]);
  assert.deepEqual(brainLabels.enforceBrainLabel(["wazig-id", "wazig-id"], null), ["wazig-id"]);
  assert.deepEqual(brainLabels.enforceBrainLabel(["wazig-id"], undefined), ["wazig-id"]);
  const withoutMedium = brainLabels.brainLabelsFromBoard([{ id: "b-hard", value: "brain-hard" }]);
  assert.deepEqual(brainLabels.enforceBrainLabel(["wazig-id"], withoutMedium), ["wazig-id"]);
});

test("brain labels: streamed HTML gets one brain marker even when the model wrote none", () => {
  const brain = brainLabels.brainLabelsFromBoard(brainBoard);
  const ids = brainBoard.map((label) => label.id);
  const none = properties.normalizeTaskWriterLabels("<h1>T</h1><p>Body</p>", ids, brain);
  assert.match(none, /<span id="ai-generated-task-tags" style="display:none">b-medium<\/span>/);
  const two = properties.normalizeTaskWriterLabels(`<p>Body</p>${labelMarker(["b-light", "wazig-id", "b-hard", "Invented"])}`, ids, brain);
  assert.match(two, />wazig-id,b-light</);
  assert.equal(properties.normalizeTaskWriterLabels("<p>Body</p>", ids, null).includes("ai-generated-task-tags"), false);
});

test("brain flag has the Everyone default the flag gate requires and is exported with the other keys", () => {
  const definition = optionalModule("src/lib/flags/definitions/htpr-9010-task-writer-brain-tag.ts").default;
  assert.ok(definition);
  assert.equal(definition.key, brainFlag);
  assert.equal(keys.HTPR_9010_TASK_WRITER_BRAIN_TAG_FLAG, brainFlag);
  assert.equal(definition.kind, "feature");
  assert.equal(definition.defaultMode, "EVERYONE");
  assert.deepEqual([...definition.related], [flag]);
  assert.equal(definition.releaseRisk.risk, "small");
});

test("chat: a brain board always gets exactly one brain label, picked by the writer or defaulted to medium", async () => {
  const cases = [
    [[], ["b-medium"]],
    [["wazig-id"], ["wazig-id", "b-medium"]],
    [["wazig-id", "b-hard"], ["wazig-id", "b-hard"]],
    [["b-light", "b-xhard", "b-hard"], ["b-light"]],
    [["Invented", "brain-hard", "foreign-id"], ["b-medium"]],
  ];
  for (const [written, expected] of cases) {
    const h = harness({ enabled: true, brain: true, boardLabels: brainBoard, output: output + (written.length ? labelMarker(written) : "") });
    assert.equal((await h.execute({ project_id: 15, brief: "Fix Wazig" })).success, true);
    const [saved] = savedIds(h, "chat");
    assert.deepEqual(sorted(saved), sorted(expected));
    assert.equal(brainOf(saved).length, 1);
    assert.deepEqual(h.labelCreates, []);
    assert.match(JSON.stringify(h.calls[0].prompt), /exactly one brain label/);
  }
});

test("chat: brain flag off or a board without brain labels keeps the old labels and prompt", async () => {
  for (const options of [{ brain: false, boardLabels: brainBoard }, { brain: true, boardLabels }]) {
    const h = harness({ enabled: true, ...options, output: output + labelMarker(["wazig-id"]) });
    assert.equal((await h.execute({ project_id: 15, brief: "Fix Wazig" })).success, true);
    assert.deepEqual(savedIds(h, "chat"), [["wazig-id"]]);
    assert.doesNotMatch(JSON.stringify(h.calls[0].prompt), /exactly one brain label/);
  }
});

test("chat: explicit labels from the caller are kept and get the writer's brain label unless they already have one", async () => {
  const h = harness({ enabled: true, brain: true, boardLabels: brainBoard, output: output + labelMarker(["wazig-id", "b-hard"]) });
  await h.execute({ project_id: 15, brief: "Fix Wazig", labels: ["bug-id"] });
  assert.deepEqual(sorted(savedIds(h, "chat")[0]), ["b-hard", "bug-id"]);
  const own = harness({ enabled: true, brain: true, boardLabels: brainBoard, output: output + labelMarker(["wazig-id", "b-hard"]) });
  await own.execute({ project_id: 15, brief: "Fix Wazig", labels: ["bug-id", "b-light"] });
  assert.deepEqual(savedIds(own, "chat"), [["bug-id", "b-light"]]);
  const off = harness({ enabled: true, brain: false, boardLabels: brainBoard, output: output + labelMarker(["wazig-id", "b-hard"]) });
  await off.execute({ project_id: 15, brief: "Fix Wazig", labels: ["bug-id"] });
  assert.deepEqual(savedIds(off, "chat"), [["bug-id"]]);
});

test("filling an empty Ctrl+J task on a brain board adds the brain label even when the task already has labels", async () => {
  const tasks = [{ title: "Fix Wazig", description: "<p>Wazig body</p>", labelIds: ["wazig-id", "b-hard"] }];
  const labeled = harness({ brain: true, boardLabels: brainBoard, existingLabels: ["bug-id"], tasks });
  assert.equal((await labeled.compose({ existingTaskId: 52 })).writerFailed, false);
  assert.deepEqual(labeled.labelSaves.flat().map((entry) => entry.labelId), ["b-hard"]);
  const bare = harness({ brain: true, boardLabels: brainBoard, tasks: [{ title: "Fix Wazig", description: "<p>Wazig body</p>", labelIds: [] }] });
  assert.equal((await bare.compose({ existingTaskId: 52 })).writerFailed, false);
  assert.deepEqual(bare.labelSaves.flat().map((entry) => entry.labelId), ["b-medium"]);
  const own = harness({ brain: true, boardLabels: brainBoard, existingLabels: ["b-light"], tasks });
  assert.equal((await own.compose({ existingTaskId: 52 })).writerFailed, false);
  assert.deepEqual(own.labelSaves.flat(), []);
  const off = harness({ brain: false, boardLabels: brainBoard, existingLabels: ["bug-id"], tasks });
  assert.equal((await off.compose({ existingTaskId: 52 })).writerFailed, false);
  assert.deepEqual(off.labelSaves.flat(), []);
});

test("structured write: every split ticket gets its own single brain label", async () => {
  const h = harness({ brain: true, boardLabels: brainBoard, tasks: [
    { title: "Fix Multiprompt", description: "<p>Small</p>", labelIds: ["multiprompt-id", "b-light", "b-hard"] },
    { title: "Fix Wazig", description: "<p>Money</p>", labelIds: ["wazig-id", "b-xhard"] },
    { title: "Third ticket", description: "<p>Plain</p>", labelIds: [] },
  ] });
  assert.equal((await h.compose()).writerFailed, false);
  const saved = savedIds(h, "compose");
  assert.deepEqual(saved.map(sorted), [["b-light", "multiprompt-id"], ["b-xhard", "wazig-id"], ["b-medium"]]);
  assert.ok(saved.every((ids) => brainOf(ids).length === 1));
  assert.deepEqual(h.labelCreates, []);
});

test("structured write: view tags stay, the writer's brain label is added once, a view brain label wins", async () => {
  const tasks = [{ title: "Fix", description: "<p>Body</p>", labelIds: ["wazig-id", "b-hard"] }];
  const view = harness({ brain: true, boardLabels: brainBoard, tasks, viewTags: [boardLabels[2]] });
  assert.equal((await view.compose({ viewProject: { id: 15 } })).writerFailed, false);
  assert.deepEqual(sorted(savedIds(view, "compose")[0]), ["b-hard", "bug-id"]);
  const owned = harness({ brain: true, boardLabels: brainBoard, tasks, viewTags: [boardLabels[2], brainBoard[3]] });
  assert.equal((await owned.compose({ viewProject: { id: 15 } })).writerFailed, false);
  assert.deepEqual(sorted(savedIds(owned, "compose")[0]), ["b-light", "bug-id"]);
  const off = harness({ brain: false, boardLabels: brainBoard, tasks, viewTags: [boardLabels[2]] });
  assert.equal((await off.compose({ viewProject: { id: 15 } })).writerFailed, false);
  assert.deepEqual(savedIds(off, "compose"), [["bug-id"]]);
});

test("compose save: server keeps one brain label and ignores invented ids", async () => {
  const on = harness({ brain: true, boardLabels: brainBoard });
  const response = await on.save({ writerLabelIds: ["wazig-id", "b-light", "b-hard", "Invented", "foreign-id"] });
  assert.equal(response.status, 200);
  assert.deepEqual(sorted(savedIds(on, "compose")[0]), ["b-light", "wazig-id"]);
  assert.deepEqual(on.labelCreates, []);
  const off = harness({ brain: false, boardLabels: brainBoard });
  assert.equal((await off.save({ writerLabelIds: ["wazig-id", "b-light", "b-hard"] })).status, 200);
  assert.deepEqual(sorted(savedIds(off, "compose")[0]), ["b-hard", "b-light", "wazig-id"]);
  const plainBoard = harness({ brain: true });
  assert.equal((await plainBoard.save({ writerLabelIds: ["wazig-id"] })).status, 200);
  assert.deepEqual(savedIds(plainBoard, "compose"), [["wazig-id"]]);
});

test("MCP drafts on a brain board carry exactly one brain label; off leaves them alone", async () => {
  for (const brain of [true, false]) {
    const h = harness({ brain, boardLabels: brainBoard, output: output + labelMarker(["multiprompt-id", "b-hard", "b-light"]) });
    const draft = await (await h.post({ project_id: 15, prompt: "Fix Multiprompt" })).json();
    assert.deepEqual(draft.labelIds, brain ? ["multiprompt-id", "b-hard"] : ["multiprompt-id", "b-hard", "b-light"]);
    assert.doesNotMatch(draft.html, /ai-generated-task-tags/);
  }
});

test("brain rule lists every brain label with its id so the writer can pick one", () => {
  const brain = brainLabels.brainLabelsFromBoard([...boardLabels, { id: "b-hard", value: "Brain-Hard" }, { id: "b-light", value: "brain-light" }, { id: "b-medium", value: "brain-medium" }]);
  assert.deepEqual(plain(brain.options), [{ id: "b-light", name: "brain-light" }, { id: "b-medium", name: "brain-medium" }, { id: "b-hard", name: "brain-hard" }]);
  const rule = brainLabels.taskWriterBrainRule(brain);
  assert.match(rule, /only the ID and never the name/);
  assert.ok(rule.includes('Brain labels: [{"id":"b-light","name":"brain-light"},{"id":"b-medium","name":"brain-medium"},{"id":"b-hard","name":"brain-hard"}].'));
  assert.match(rule, /exactly one brain label/);
  assert.match(rule, /typo/);
  assert.match(rule, /payments/);
  assert.doesNotMatch(rule, /"name":"brain-extra-hard"/);
});

test("the board vocabulary cuts a long label list, so brain ids must come from the brain rule", async () => {
  const { formatBoardVocabulary } = load(path.join(root, "src/app/api/ai/_lib/taskWriterBoardResearch.ts"));
  const longBoard = [
    ...Array.from({ length: 60 }, (_, index) => ({ id: `0f0f0f0f-0000-4000-8000-${String(index).padStart(12, "0")}`, value: `Label number ${index}` })),
    { id: "8ab3def4-0000-4000-8000-000000000001", value: "brain-light" },
    { id: "8ab3def4-0000-4000-8000-000000000002", value: "brain-medium" },
    { id: "8ab3def4-0000-4000-8000-000000000003", value: "brain-hard" },
    { id: "8ab3def4-0000-4000-8000-000000000004", value: "brain-extra-hard" },
  ];
  const vocabulary = formatBoardVocabulary({ labels: longBoard.map(({ id, value }) => ({ id, name: value })) });
  assert.doesNotMatch(vocabulary, /brain-light/);
  const h = harness({ brain: true, boardLabels: longBoard, output });
  assert.equal((await h.post({ project_id: 15, prompt: "Fix a typo" })).status, 200);
  const prompt = JSON.stringify(h.calls[0].prompt);
  for (const option of brainLabels.brainLabelsFromBoard(longBoard).options) assert.ok(prompt.includes(option.id) && prompt.includes(option.name), option.name);
});

const urgentPriority = constants.PriorityConstants.find((entry) => entry.Priority_Value === "Urgent").priority_index;
const priorityMarkerCount = (html) => (html.match(/ai-generated-task-priority/g) ?? []).length;

test("urgency words: the listed words and translations count, negated or look-alike ones do not", () => {
  const urgent = [
    "Fix login, it is urgent", "URGENT: checkout is broken", "do this asap", "needs doing today", "the API is down right now",
    "fix it immediately", "this is a blocker for the release", "production down for all users", "prod is down", "Das ist dringend", "Bitte sofort beheben",
    "C'est urgent", "a faire tout de suite", "es urgente", "hazlo ahora mismo", "dit is dringend", "doe het meteen", "A.S.A.P. please",
    "Not sure why, but fix it today", "please do not forget, this is urgent",
  ];
  const calm = [
    "This is not urgent", "not that urgent", "Non-urgent cleanup", "isn't urgent at all", "no longer a blocker", "Not today", "never urgent",
    "Add a dark mode toggle", "Rename the unblock button", "Improve the ad blocker detection copy", "Add urgency labels to the docs", "Keep tasks in a todays list",
    "", "nicht dringend", "pas urgent",
  ];
  for (const note of urgent) assert.equal(urgency.noteIsUrgent(note), true, note);
  for (const note of calm) assert.equal(urgency.noteIsUrgent(note), false, note);
});

test("urgency note: the user's own words are read, not the original description inside the prompt", () => {
  const fromDescription = urgency.taskWriterUserNote({ PROMPT: "Original Description: <p>urgent old text</p>\nMake it shorter", userRetrievalTexts: [], taskDescription: "<p>urgent old text</p>" });
  assert.equal(urgency.noteIsUrgent(fromDescription), false);
  assert.equal(urgency.taskWriterUserNote({ PROMPT: "p", userRetrievalTexts: ["a", "b asap"], taskDescription: "" }), "a\nb asap");
  assert.equal(urgency.taskWriterUserNote({ PROMPT: "fix it", userRetrievalTexts: [], taskDescription: "" }), "fix it");
});

test("urgency: forcing Urgent replaces the model's priority and leaves title, size and body alone", () => {
  const plainProps = properties.extractTaskWriterProperties(output);
  const forced = properties.extractTaskWriterProperties(output, { forceUrgent: true });
  assert.equal(plainProps.priority, 2);
  assert.equal(forced.priority, urgentPriority);
  assert.equal(forced.title, plainProps.title);
  assert.equal(forced.estimate, plainProps.estimate);
  assert.equal(forced.description, plainProps.description);
  assert.equal(properties.extractTaskWriterProperties(output, { forceUrgent: false }).priority, 2);
  assert.equal(properties.extractTaskWriterProperties('<h1 id="ai-generated-task-title">T</h1><p>Body</p>', { forceUrgent: true }).priority, urgentPriority);
});

test("urgency: the marker rewrite keeps exactly one priority marker and adds one when the model wrote none", () => {
  const rewritten = properties.forceUrgentPriorityMarker(output);
  assert.equal(priorityMarkerCount(rewritten), 1);
  assert.equal(properties.extractTaskWriterProperties(rewritten).priority, urgentPriority);
  assert.equal(properties.extractTaskWriterProperties(rewritten).estimate, properties.extractTaskWriterProperties(output).estimate);
  const added = properties.forceUrgentPriorityMarker("<h1 id=\"ai-generated-task-title\">T</h1><p>Body</p>");
  assert.equal(priorityMarkerCount(added), 1);
  assert.equal(properties.extractTaskWriterProperties(added).priority, urgentPriority);
  assert.equal(properties.extractTaskWriterProperties(added).description, "<p>Body</p>");
});

test("urgency flag ships to everyone as a small feature and is exported with the other keys", () => {
  const definition = load(path.join(root, "src/lib/flags/definitions/htpr-9009-writer-urgency.ts")).default;
  assert.equal(definition.key, urgencyFlag);
  assert.equal(keys.HTPR_9009_WRITER_URGENCY_FLAG, urgencyFlag);
  assert.equal(definition.kind, "feature");
  assert.equal(definition.defaultMode, "EVERYONE");
  assert.equal(definition.releaseRisk.risk, "small");
});

test("MCP drafts: an urgency word makes the priority Urgent; no word, a negation or the flag off keeps the model's priority", async () => {
  const baseline = await (await harness({ urgency: false }).post({ project_id: 15, prompt: "Fix login" })).json();
  assert.equal(baseline.priority, 2);
  for (const [urgencyOn, prompt, expected] of [[true, "Fix login asap", urgentPriority], [true, "Fix login, it is not urgent", 2], [true, "Fix login", 2], [false, "Fix login asap", 2]]) {
    const h = harness({ urgency: urgencyOn });
    const draft = await (await h.post({ project_id: 15, prompt })).json();
    assert.equal(draft.priority, expected, `${urgencyOn} ${prompt}`);
    assert.equal(draft.title, baseline.title);
    assert.equal(draft.html, baseline.html);
    assert.equal(draft.estimate, baseline.estimate);
  }
});

test("MCP drafts: a model that wrote no priority still gets Urgent from the note", async () => {
  const h = harness({ urgency: true, output: '<h1 id="ai-generated-task-title">Writer title</h1><p>Writer body.</p>' });
  const draft = await (await h.post({ project_id: 15, prompt: "blocker: nobody can log in" })).json();
  assert.equal(draft.priority, urgentPriority);
  assert.doesNotMatch(draft.html, /ai-generated-task-priority/);
});

test("chat: an urgent brief saves the ticket as Urgent and a calm one keeps the writer's priority", async () => {
  const urgent = harness({ enabled: true, urgency: true });
  assert.equal((await urgent.execute({ project_id: 15, brief: "Checkout is broken, fix it right now" })).success, true);
  assert.equal(urgent.saved[0].priorityIndex, urgentPriority);
  const calm = harness({ enabled: true, urgency: true });
  assert.equal((await calm.execute({ project_id: 15, brief: "Checkout copy looks off" })).success, true);
  assert.equal(calm.saved[0].priorityIndex, 2);
});

test("structured write: only urgent notes carry the Urgent marker, titles and bodies are untouched", async () => {
  const tasks = [{ title: "Fix login", description: "<p>Login body</p>", labelIds: [] }, { title: "Add export", description: "<p>Export body</p>", labelIds: [] }];
  const urgent = harness({ urgency: true, tasks });
  assert.equal((await urgent.compose({ text: "Fix login immediately and add export" })).writerFailed, false);
  const urgentTasks = JSON.parse(urgent.writerResponses[0]).tasks;
  assert.deepEqual(urgentTasks.map((task) => task.title), ["Fix login", "Add export"]);
  for (const task of urgentTasks) {
    assert.equal(properties.extractTaskWriterProperties(task.description).priority, urgentPriority);
    assert.equal(priorityMarkerCount(task.description), 1);
  }
  assert.deepEqual(urgentTasks.map((task) => properties.extractTaskWriterProperties(task.description).description), ["<p>Login body</p>", "<p>Export body</p>"]);
  for (const [urgencyOn, text] of [[true, "Fix login and add export"], [true, "Fix login, this is not urgent"], [false, "Fix login asap"]]) {
    const h = harness({ urgency: urgencyOn, tasks });
    assert.equal((await h.compose({ text })).writerFailed, false);
    assert.deepEqual(JSON.parse(h.writerResponses[0]).tasks.map((task) => task.description), ["<p>Login body</p>", "<p>Export body</p>"], text);
  }
});
