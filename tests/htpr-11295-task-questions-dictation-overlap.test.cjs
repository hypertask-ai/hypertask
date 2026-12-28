const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const tick = () => new Promise((resolve) => setImmediate(resolve));
const quiet = { globals: { console: { warn() {}, error() {} } } };
const nextServer = { NextResponse: { json: (body, init) => Response.json(body, init) } };
const updatedAt = new Date("2026-12-01T00:00:00.000Z");
const viewerComment = { creatorId: 7, text: "Mine", createdAt: updatedAt };
const skill = { id: 18, slug: "deeper", name: "Deeper", body: "Go deeper", updatedAt };
const writtenSkill = { id: 18, slug: "deeper", name: "Deeper", updatedAt: updatedAt.toISOString() };
const skillFollowup = { skills: [writtenSkill], originalInput: "/deeper Retry payments" };

function recorder(held) {
  const started = [];
  const gates = {};
  const lookup = (name, value) => async (...args) => {
    started.push(name);
    if (held.includes(name) && !gates[name]) {
      gates[name] = Promise.withResolvers();
      await gates[name].promise;
    }
    return typeof value === "function" ? value(...args) : value;
  };
  const count = (name) => started.filter((entry) => entry === name).length;
  const release = (...names) => names.forEach((name) => gates[name].resolve());
  return { started, release, lookup, count };
}

function questions({ held = [], systemModel = { model: "fixture", provider: "gateway" }, comments = [], older = [], failures = {} } = {}) {
  const h = recorder(held);
  const generated = [];
  const outcome = (name, value) => () => {
    if (failures[name]) throw failures[name];
    return value;
  };
  const task = {
    id: 43, userId: 7, projectId: 15, title: "Checkout", section: "Todo", status: "Normal",
    project: { teamId: "team", team: { aiProviderSettings: {} }, ai_custom_instructions: [] },
    description_: { content: "Retry payments" }, assignees: [], comments,
  };
  const route = loadModule("src/app/api/ai/task-questions/route.ts", {
    ai: {
      Output: { object: (value) => value },
      generateText: async (input) => { generated.push(input); return { output: { questions: ["Which window?"], followup: "Details" } }; },
      ...Object.fromEntries(["NoObjectGeneratedError", "NoOutputGeneratedError"].map((name) => [name, { isInstance: () => false }])),
    },
    "next/server": nextServer,
    "@/lib/net/downloadWithoutBrotli": {},
    "@/lib/ai/prompts/registry": { renderPrompt: (id) => id },
    "@/lib/errors/reportError": { reportError: async () => {} },
    "@/lib/auth/getSessionUser": { getSessionUser: h.lookup("session", { userId: 7 }) },
    "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run() },
    "@/app/api/ai/_lib/allowanceRefusal": { warnIfAllowanceRefused: () => null },
    "@/app/api/ai/_lib/modelProvider": { resolveAiModel: (...args) => args, configureAiModelUsage() {}, providerOptionsForAiModel: () => ({}) },
    "@/app/api/ai/_lib/byokKeys": {
      getAiDefaultModelContext: h.lookup("defaults", outcome("defaults", { haiku55Enabled: false })),
      getTeamGatewayApiKey: h.lookup("key", "team-key"),
    },
    "@/app/api/ai/_lib/promptCache": { cachedInstructionsForUser: h.lookup("instructions", (_id, { fixed }) => `cached:${fixed}`) },
    "@/app/api/ai/_lib/editorAi": { getCurrentUserFromCookies: h.lookup("viewer", { id: 7, displayName: "QA" }) },
    "@/app/api/ai/_lib/taskContent": { convertHtmlToText: (value) => value, isSessionNoise: () => false },
    "@/app/api/ai/_lib/systemModelLadder": { resolveSystemModel: () => systemModel },
    "@/app/api/ai/_lib/skills": { resolveSkills: h.lookup("skills", { skills: [skill], cleanedText: "Retry payments" }) },
    "@/lib/tasks/redactWaitingActivities": { withPublicWaitingActivities: h.lookup("activities", (rows) => rows) },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/lib/prisma": { default: {
      task: { findFirst: async () => task },
      comment: { findMany: h.lookup("older", outcome("older", older)), count: h.lookup("newer", 2) },
    } },
  }, quiet);
  const post = (body = {}) => route.POST({ headers: new Headers(), json: h.lookup("json", { taskId: 43, ...body }) });
  return { ...h, generated, post };
}

test("task questions reads the viewer once and overlaps the session with the body", async () => {
  const h = questions({ held: ["session", "json"] });
  const pending = h.post();
  await tick();
  assert.deepEqual(h.started, ["viewer", "session", "json"]);
  h.release("session", "json");
  assert.deepEqual(await (await pending).json(), { questions: ["Which window?"] });
  assert.equal(h.count("viewer"), 1);
});

test("task questions overlaps comment privacy with skill resolution", async () => {
  const h = questions({ held: ["activities", "skills"] });
  const pending = h.post({ kind: "new-ticket", skillFollowup });
  await tick();
  assert.deepEqual(h.started.slice(3), ["activities", "skills"]);
  h.release("activities", "skills");
  assert.equal((await (await pending).json()).followup, "Details");
});

test("task questions overlaps model defaults with both viewer comment reads", async () => {
  for (const [read, options] of [["older", {}], ["newer", { comments: [viewerComment] }]]) {
    const h = questions({ held: ["defaults", read], ...options });
    const pending = h.post();
    await tick();
    assert.deepEqual(h.started.slice(-2), ["defaults", read]);
    h.release("defaults", read);
    assert.equal((await pending).status, 200);
    assert.equal(h.generated.length, 1);
  }
});

test("task questions overlaps the team key with cached instructions and uses both", async () => {
  const h = questions({ held: ["key", "instructions"] });
  const pending = h.post();
  await tick();
  assert.deepEqual([h.count("key"), h.count("instructions")], [1, 1]);
  h.release("key", "instructions");
  await pending;
  assert.equal(h.generated[0].instructions, "cached:task-questions-context-1");
  assert.deepEqual(h.generated[0].model, ["gateway", "fixture", "team-key"]);
});

test("task questions skips key and instructions without a system model", async () => {
  const h = questions({ systemModel: null });
  assert.deepEqual(await (await h.post()).json(), { questions: [] });
  assert.deepEqual([h.count("defaults"), h.count("key"), h.count("instructions")], [1, 0, 0]);
  assert.equal(h.generated.length, 0);
});

test("task questions falls back cleanly when model and comment reads both fail", async () => {
  const h = questions({ failures: { defaults: new Error("defaults"), older: new Error("older") } });
  assert.deepEqual(await (await h.post()).json(), { questions: [] });
  await tick();
  assert.equal(h.generated.length, 0);
});

function dictation({ held = [], guest = false, projectId = 15, enabled = true } = {}) {
  const h = recorder(held);
  const transcribed = [];
  const route = loadModule("src/app/api/ai/audio-transcript/route.ts", {
    ai: {},
    "next/server": nextServer,
    "@/lib/net/downloadWithoutBrotli": {},
    "@/lib/errors/reportError": { reportError: async () => {} },
    "@/app/api/ai/_lib/editorAi": { errorMessage: (error) => error.message, SSE_HEADERS: {} },
    "@/app/api/ai/_lib/providerGate": { getProjectTeamProviderContext: h.lookup("team", { projectId, teamId: "team", settings: {} }) },
    "@/lib/systemModelLadder": { isAiFeatureEnabled: () => enabled },
    "@/lib/dictationSse": { normalizeDictationTranscriptForSse: (value) => value },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) },
    "@/lib/demo/guestGuard": { isGuestUserId: h.lookup("guest", guest) },
    "@/lib/dictationProvider": { resolveDictationLanguage: (value) => value ?? "auto", resolveDictationProvider: () => "fixture" },
    "@/lib/prisma": { default: { userSetting: { findUnique: h.lookup("language", { dictationLanguage: "de" }) } } },
    "@/lib/services/dictation/transcriptionProviders": {
      DictationAudioTooLargeError: class extends Error {}, MAX_DICTATION_AUDIO_BYTES: 1000,
      transcribeAudioFile: async (...args) => { transcribed.push(args); return "Hallo"; },
    },
    "@/app/api/ai/_lib/allowanceRefusal": { warnIfAllowanceRefused: () => null },
  }, quiet);
  const post = (body = { audioFile: "YXVkaW8=", projectId: 15 }) => route.POST({ headers: new Headers(), json: h.lookup("json", body) });
  return { ...h, transcribed, post };
}

test("dictation overlaps the guest check with the body and refuses guests first", async () => {
  const h = dictation({ held: ["guest", "json"], guest: true });
  const pending = h.post({});
  await tick();
  assert.deepEqual(h.started, ["guest", "json"]);
  h.release("json", "guest");
  assert.equal((await pending).status, 403);
  assert.equal((await dictation().post({})).status, 400);
});

test("dictation overlaps the team with one language read", async () => {
  const h = dictation({ held: ["team", "language"] });
  const pending = h.post();
  await tick();
  assert.deepEqual(h.started.slice(-2), ["team", "language"]);
  h.release("team", "language");
  assert.match(await (await pending).text(), /Hallo/);
  assert.equal(h.transcribed[0][2].language, "de");
  assert.equal(h.count("language"), 1);
});

test("dictation never transcribes for a missing board or a disabled feature", async () => {
  for (const [options, status] of [[{ projectId: 99 }, 404], [{ enabled: false }, 403]]) {
    const h = dictation(options);
    assert.equal((await h.post()).status, status);
    assert.equal(h.transcribed.length, 0);
  }
});
