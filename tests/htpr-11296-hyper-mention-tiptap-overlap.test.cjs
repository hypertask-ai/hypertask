const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const user = { id: 985, email: "qa@example.test", displayName: "QA" };
const quiet = { globals: { console: { error() {}, warn() {}, info() {} } } };
const activeTeam = { projectId: 15, settings: { enabled: true } };
const disabledTeam = { projectId: 15, settings: { enabled: false } };

function gateSet(names) {
  const started = [];
  const gates = Object.fromEntries(names.map((name) => [name, Promise.withResolvers()]));
  const hold = (name) => () => {
    started.push(name);
    return gates[name].promise;
  };
  return { started, gates, hold };
}

async function settle() {
  for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setImmediate(resolve));
}

function sharedStubs(hold) {
  return {
    "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run() },
    "@/lib/net/downloadWithoutBrotli": {},
    "@/lib/errors/reportError": { reportError: async () => undefined },
    "@/app/api/ai/_lib/allowanceRefusal": { warnIfAllowanceRefused: () => null },
    "@/app/api/ai/_lib/currentTaskContext": { resolveAiUsageTaskId: hold("usage") },
    "@/app/api/ai/_lib/providerGate": { getProjectTeamProviderContext: hold("team") },
    "@/lib/systemModelLadder": { isAiFeatureEnabled: (_feature, settings) => settings.enabled },
    ai: {},
  };
}

function hyperHarness() {
  const { started, gates, hold } = gateSet(["usage", "team", "skills", "haiku"]);
  const mentionFlags = [];
  const { POST } = loadModule("src/app/api/ai/hyper-mentioned/route.ts", {
    ...sharedStubs(hold),
    "@/app/api/ai/_lib/planGate": { haiku55ModelEnabled: hold("haiku") },
    "@/app/api/ai/_lib/modelProvider": {},
    "@/lib/ai/prompts/registry": {},
    "@/lib/prisma": {
      default: {
        user: { findUnique: async () => user },
        task: { findFirst: async () => ({ id: 42, userId: 985 }) },
      },
    },
    "@/lib/ai/hyperAiConfirmation": {},
    "@/app/api/ai/_lib/editorAi": {
      getCurrentUserFromCookies: async () => user,
      errorMessage: (error) => error.message,
      selectTaskWriterModel: async () => {
        started.push("model");
        throw new Error("model selection reached");
      },
    },
    "@/utils/controllers/comments/createCommentService": {},
    "@/utils/controllers/comments/linkifyTicketRefs": {},
    "@/utils/controllers/comments/ticketRefLinker": {},
    "@/utils/helperFunctions/sanitizeRichHtml": {},
    "@/app/api/ai/_lib/skills": { resolveSkills: hold("skills") },
    "@/lib/aiModelOptions": {
      aiModelOptions: [],
      resolveAiModelMention: (_label, haikuEnabled) => {
        mentionFlags.push(haikuEnabled);
        return null;
      },
    },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 985 }) },
    "@/lib/auth/cookieIdentity": { verifyCookieIdentity: async () => ({ status: "verified", id: 985 }) },
    "@/lib/auth/session": { SESSION_COOKIE: "session" },
    "@/lib/mcp/auth": {},
    "@/app/api/ai/_lib/hyperAiTools": {},
  }, quiet);
  const send = () => POST(new NextRequest("https://app.hypertask.ai/api/ai/hyper-mentioned", {
    method: "POST",
    body: JSON.stringify({ projectId: 15, taskId: 42, text: "Summarize this" }),
  }));
  return { started, gates, mentionFlags, send };
}

function tiptapHarness() {
  const { started, gates, hold } = gateSet(["session", "body", "team", "usage"]);
  const { POST } = loadModule("src/app/api/ai/tiptap-forwardslash/route.ts", {
    ...sharedStubs(hold),
    "@/lib/auth/getSessionUser": { getSessionUser: hold("session") },
    "@/utils/controllers/projects/getAllIncludes": {},
    "@/app/api/ai/_lib/editorAi": {
      getCurrentUserFromCookies: async () => user,
      extractHtmlBlocks: (content) => ({ stripped: content, blocks: [] }),
      selectTiptapModel: async ({ taskId }) => {
        started.push(`model:${taskId}`);
        throw new Error("model selection reached");
      },
    },
    "@/app/api/ai/_lib/taskWriterRun": {},
    "@/lib/prisma": { default: {} },
  }, quiet);
  const send = () => POST({ headers: new Headers(), json: hold("body") });
  return { started, gates, send };
}

test("hyper-mentioned overlaps both lookup pairs before selecting a model", async () => {
  const { started, gates, mentionFlags, send } = hyperHarness();
  const pending = send();
  await settle();
  assert.deepEqual([...started].sort(), ["team", "usage"]);
  gates.usage.resolve(42);
  await settle();
  assert.equal(started.length, 2);
  gates.team.resolve(activeTeam);
  await settle();
  assert.deepEqual(started.slice(2).sort(), ["haiku", "skills"]);
  gates.skills.resolve({ cleanedText: "Summarize this" });
  await settle();
  assert.equal(started.includes("model"), false);
  gates.haiku.resolve(true);
  assert.equal((await pending).status, 500);
  assert.deepEqual(mentionFlags, [true]);
  assert.equal(started.at(-1), "model");
});

for (const { name, usage, team, status } of [
  { name: "a missing task wins over a mismatched disabled team", usage: null, team: { ...disabledTeam, projectId: null }, status: 400 },
  { name: "a missing task wins over a failed team lookup", usage: null, team: new Error("team failed"), status: 400 },
  { name: "a mismatched team wins over a disabled feature", usage: 42, team: { ...disabledTeam, projectId: null }, status: 404 },
  { name: "a disabled feature is refused", usage: 42, team: disabledTeam, status: 403 },
]) {
  test(`hyper-mentioned: ${name}`, async () => {
    const { started, gates, send } = hyperHarness();
    const pending = send();
    await settle();
    gates.usage.resolve(usage);
    if (team instanceof Error) gates.team.reject(team);
    else gates.team.resolve(team);
    assert.equal((await pending).status, status);
    assert.deepEqual([...started].sort(), ["team", "usage"]);
  });
}

for (const { name, team, status, tail } of [
  { name: "selects a model once both lookups finish", team: activeTeam, status: 500, tail: ["model:42"] },
  { name: "refuses a disabled feature before selecting a model", team: disabledTeam, status: 403, tail: [] },
]) {
  test(`tiptap-forwardslash overlaps both lookup pairs and ${name}`, async () => {
    const { started, gates, send } = tiptapHarness();
    const pending = send();
    await settle();
    assert.deepEqual([...started].sort(), ["body", "session"]);
    gates.body.resolve({ content: "Draft", command: "ImproveReadability", taskId: 42 });
    await settle();
    assert.equal(started.length, 2);
    gates.session.resolve({ userId: 985 });
    await settle();
    assert.deepEqual(started.slice(2).sort(), ["team", "usage"]);
    gates.team.resolve(team);
    await settle();
    assert.equal(started.length, 4);
    gates.usage.resolve(42);
    assert.equal((await pending).status, status);
    assert.deepEqual(started.slice(4), tail);
  });
}

test("tiptap-forwardslash keeps session failures ahead of body failures", async () => {
  const { gates, send } = tiptapHarness();
  const pending = send();
  gates.body.reject(new Error("invalid body"));
  gates.session.reject(new Error("session failed"));
  await assert.rejects(pending, /session failed/);
});

test("tiptap-forwardslash reports an unreadable body as a handled failure", async () => {
  const { gates, send } = tiptapHarness();
  const pending = send();
  gates.session.resolve(null);
  gates.body.reject(new Error("invalid body"));
  assert.equal((await pending).status, 500);
});
