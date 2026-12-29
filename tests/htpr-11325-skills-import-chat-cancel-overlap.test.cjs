const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const tick = () => new Promise((resolve) => setImmediate(resolve));
const next = { NextResponse: { json: (body, init) => Response.json(body, init) } };
const sessionId = "11111111-1111-4111-8111-111111111111";

function gatedCalls(names) {
  const started = [];
  const gates = Object.fromEntries(names.map((name) => [name, Promise.withResolvers()]));
  const call = (name) => {
    started.push(name);
    return gates[name].promise;
  };
  return { started, gates, call };
}

function skillImport() {
  const calls = gatedCalls(["team", "scope"]);
  const imported = [];
  class SkillValidationError extends Error {}
  const { POST } = loadModule("src/app/api/ai/skills/import/route.ts", {
    "next/server": next,
    "@/lib/errors/reportError": { reportError: async () => {} },
    "@/lib/prisma": { default: {} },
    "@/app/api/ai/_lib/editorAi": { getCurrentUserFromCookies: async () => ({ id: 6 }) },
    "@/app/api/ai/_lib/skillMarkdown": { SkillValidationError },
    "@/app/api/ai/_lib/skillAccess": {
      assertSkillScopeAccess: () => calls.call("scope"),
      skillErrorResponse: (error) => Response.json({ error: error.message }, { status: 400 }),
    },
    "@/app/api/ai/_lib/skillImport": {
      importSkillsFromGitHub: async (url) => {
        imported.push(url);
        return [{ slug: "review" }];
      },
    },
    "@/utils/controllers/teams/hasTeamMembershipAccess": { hasTeamMembershipAccess: () => calls.call("team") },
  });
  const body = { url: "https://github.com/acme/skills", scope: "project", projectId: 15, teamId: "team-1", dryRun: true };
  return { ...calls, imported, send: () => POST({ json: async () => body }) };
}

function chatCancel() {
  const calls = gatedCalls(["sidebar", "agent"]);
  const cancellations = [];
  const reports = [];
  const { POST } = loadModule("src/app/api/ai/chat/cancel/route.ts", {
    "next/server": next,
    "@/lib/agents/chatAccess": { loadSidebarChatRequest: () => calls.call("sidebar") },
    "@/lib/errors/reportError": { reportError: async (report) => reports.push(report) },
    "@/app/api/ai/_lib/requestUser": { getAiRequestUser: async () => ({ id: 6 }), getCliBearerChatUser: async () => null },
    "@/lib/ai/tools/helpers": { loadActingAgent: () => calls.call("agent") },
    "../stream/streamLease": {
      requestAiChatCancellation: async (...args) => {
        cancellations.push(args);
        return "cancelling";
      },
    },
  });
  const body = { session_id: sessionId, assistant_message_id: sessionId, stream_id: sessionId };
  return { ...calls, cancellations, reports, send: () => POST({ json: async () => body }) };
}

test("skill import overlaps access checks and imports only after both pass", async () => {
  const { send, started, gates, imported } = skillImport();
  const pending = send();
  await tick();
  assert.deepEqual(started, ["team", "scope"]);
  gates.team.resolve(true);
  await tick();
  assert.deepEqual(imported, []);
  gates.scope.resolve({ userId: null, projectId: 15 });
  assert.deepEqual(await (await pending).json(), { skills: [{ slug: "review" }] });
  assert.equal(imported.length, 1);
});

test("skill import refuses on either check and team denial wins", async () => {
  for (const [teamAllowed, status, error] of [[false, 403, "Team access denied"], [true, 400, "Scope denied"]]) {
    const { send, gates, imported } = skillImport();
    const pending = send();
    await tick();
    gates.scope.reject(new Error("Scope denied"));
    await tick();
    gates.team.resolve(teamAllowed);
    const response = await pending;
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { error });
    assert.deepEqual(imported, []);
  }
});

test("chat cancel overlaps lookups and passes the acting agent through", async () => {
  const { send, started, gates, cancellations } = chatCancel();
  const pending = send();
  await tick();
  assert.deepEqual(started, ["sidebar", "agent"]);
  gates.agent.resolve({ id: "agent-1" });
  await tick();
  assert.deepEqual(cancellations, []);
  gates.sidebar.resolve({ ok: true });
  assert.equal((await pending).status, 200);
  assert.deepEqual(cancellations, [[6, sessionId, sessionId, sessionId, undefined, "agent-1"]]);
});

test("chat cancel keeps sidebar denial ahead of agent failure, which returns 503", async () => {
  const denied = { ok: false, status: 404, error: "Chat not found" };
  for (const [access, status, reported] of [[denied, 404, 0], [{ ok: true }, 503, 1]]) {
    const { send, gates, cancellations, reports } = chatCancel();
    const pending = send();
    await tick();
    gates.agent.reject(new Error("agent lookup failed"));
    await tick();
    gates.sidebar.resolve(access);
    assert.equal((await pending).status, status);
    assert.equal(reports.length, reported);
    assert.deepEqual(cancellations, []);
  }
});
