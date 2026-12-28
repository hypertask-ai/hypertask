const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const settle = () => new Promise((resolve) => setImmediate(resolve));
const agentTarget = "11111111-1111-4111-8111-111111111111";
class ProjectAccessError extends Error {}

function gatedReads() {
  const started = [];
  const gates = new Map();
  const read = (name) => () => {
    started.push(name);
    const gate = Promise.withResolvers();
    gates.set(name, gate);
    return gate.promise;
  };
  const finish = (name, outcome) => {
    if (outcome instanceof Error) gates.get(name).reject(outcome);
    else gates.get(name).resolve(outcome);
  };
  return { started, read, finish };
}

async function finishInReverse(reads, names, outcomes) {
  for (const name of [...names].reverse()) {
    reads.finish(name, outcomes[name]);
    await settle();
  }
}

function inviteHarness(actingAgentId = "agent-a") {
  const reads = gatedReads();
  const effects = [];
  const { createProjectAdminTool } = loadModule("src/lib/ai/tools/projectAdmin.ts", {
    ai: { tool: (definition) => definition },
    "@/lib/prisma": {
      default: {
        member: {},
        user: { findUnique: async () => { effects.push("lookup"); return { email: "person@example.com" }; } },
      },
    },
    "@/lib/planLimits": {},
    "@/lib/ai/bulkConfirmation": {},
    "@/lib/ai/tools/helpers": { sanitizeForJson: (value) => value },
    "@/lib/ai/tools/execution": {
      withToolErrors: (run) => (input) => run(input).catch((error) => ({ success: false, error: error.message })),
    },
    "@/lib/mcp/tasks/services": { validateProjectAccess: reads.read("access") },
    "@/lib/mcp/agents/scopes": { requireRole: reads.read("role") },
    "@/lib/mcp/agents/delegatedAccess": {
      checkAgentBoardDelegation: reads.read("delegation"),
      assertAgentBoardInviteScope: reads.read("scope"),
    },
    "@/utils/controllers/projects/isProjectAdmin": { default: reads.read("admin") },
    "@/utils/controllers/projects/boardQuota": {},
    "@/utils/controllers/agents/boardMembers": {
      addAgentToBoard: async () => {
        effects.push("agent");
        return { ok: true, member: { agent: { id: agentTarget, displayName: "Agent" } } };
      },
    },
    "@/pages/api/invite/createInviteLink": {
      addMemberController: async () => { effects.push("member"); return { status: 200 }; },
    },
  });
  const { execute } = createProjectAdminTool({
    user: { id: 6 }, actingAgentId, teamScope: null, sendStatus: () => {},
  }).hypertask_project_admin;
  const invite = (userToAdd) => execute({ action: "invite_member", project_id: 15, userToAdd });
  return { ...reads, effects, invite };
}

for (const [userToAdd, authorization, expectedEffects] of [
  [agentTarget, "delegation", ["agent"]],
  [7, "role", ["lookup", "member"]],
]) {
  const names = ["access", "admin", authorization, "scope"];
  const passing = { access: { error: null }, admin: true, [authorization]: null, scope: undefined };
  const refusals = {
    access: [{ error: { status: 403, message: "hidden" } }, "User does not have permission to view members of this project"],
    admin: [false, "Only the board owner or a project admin can add members"],
    [authorization]: [{ json: async () => ({ success: false, error: "role refused" }) }, "role refused"],
    scope: [new Error("scope refused"), "scope refused"],
  };

  test(`${authorization}: all four agent invite checks overlap before any effect`, async () => {
    const run = inviteHarness();
    const pending = run.invite(userToAdd);
    await settle();
    assert.deepEqual(run.started, names);
    assert.deepEqual(run.effects, []);
    await finishInReverse(run, names, passing);
    assert.equal((await pending).success, true);
    assert.deepEqual(run.effects, expectedEffects);
  });

  for (const [index, first] of names.entries()) {
    test(`${authorization}: a ${first} refusal wins over later refusals without effects`, async () => {
      const run = inviteHarness();
      const pending = run.invite(userToAdd);
      await settle();
      const failing = Object.fromEntries(names.slice(index).map((name) => [name, refusals[name][0]]));
      await finishInReverse(run, names, { ...passing, ...failing });
      assert.deepEqual(await pending, { success: false, error: refusals[first][1] });
      assert.deepEqual(run.effects, []);
    });
  }
}

test("a person inviting without an agent only needs the board access check", async () => {
  const run = inviteHarness(null);
  const pending = run.invite("person@example.com");
  await settle();
  assert.deepEqual(run.started, ["access"]);
  run.finish("access", { error: null });
  assert.equal((await pending).success, true);
  assert.deepEqual(run.effects, ["member"]);
});

function skillHarness(method, body) {
  const reads = gatedReads();
  const effects = [];
  const effect = (name, value) => async () => { effects.push(name); return value; };
  const file = ["GET", "POST"].includes(method) ? "route.ts" : "[id]/route.ts";
  const route = loadModule(`src/app/api/ai/skills/${file}`, {
    "@/lib/errors/reportError": { reportError: async () => {} },
    "@/app/api/ai/_lib/editorAi": { getCurrentUserFromCookies: async () => ({ id: 6 }) },
    "@/app/api/ai/_lib/customInstructions": { ProjectAccessError, assertProjectAccess: reads.read("project") },
    "@/app/api/ai/_lib/skillAccess": {
      assertSkillScopeAccess: reads.read("scope"),
      getAccessibleSkill: reads.read("skill"),
      skillErrorResponse: (error) => Response.json({ error: error.message }, { status: 400 }),
    },
    "@/lib/ai/builtinBoardSkills": { visibleBuiltInBoardSkills: () => [] },
    "@/utils/controllers/teams/hasTeamMembershipAccess": { hasTeamMembershipAccess: reads.read("team") },
    "@/lib/prisma": {
      default: { aI_Skill: { findMany: effect("list", []), create: effect("write", {}), update: effect("write", {}), delete: effect("write", {}) } },
    },
  });
  const request = { nextUrl: new URL("https://example.invalid/?projectId=15&teamId=team-a"), json: async () => body };
  return { ...reads, effects, send: () => route[method](request, { params: Promise.resolve({ id: "9" }) }) };
}

const teamDenied = [403, "Team access denied"];
const missingProject = new ProjectAccessError("Project missing");
const missingSkill = new Error("Skill missing");
const body = { teamId: "team-a", scope: "project", projectId: 15, name: "Review", body: "Review changes" };
for (const [method, first, second, passing, denials, status, effects] of [
  ["GET", "project", "team", { project: {}, team: true }, { project: [missingProject, 404, "Project missing"], team: [false, ...teamDenied] }, 200, ["list"]],
  ["POST", "team", "scope", { team: true, scope: { userId: null, projectId: 15 } }, { team: [false, ...teamDenied], scope: [missingProject, 404, "Project missing"] }, 201, ["write"]],
  ["PATCH", "skill", "team", { skill: { id: 9, slug: "review" }, team: true }, { skill: [missingSkill, 400, "Skill missing"], team: [false, ...teamDenied] }, 200, ["write"]],
  ["DELETE", "team", "skill", { team: true, skill: { id: 9 } }, { team: [false, ...teamDenied], skill: [missingSkill, 400, "Skill missing"] }, 200, ["write"]],
]) {
  for (const [label, failing] of [["success", []], ["both refused", [first, second]], [`${second} refused`, [second]]]) {
    test(`skills ${method}: ${label} keeps overlap and response precedence`, async () => {
      const run = skillHarness(method, body);
      const pending = run.send();
      await settle();
      assert.deepEqual([...run.started].sort(), [first, second].sort());
      assert.deepEqual(run.effects, []);
      const outcomes = { ...passing, ...Object.fromEntries(failing.map((name) => [name, denials[name][0]])) };
      await finishInReverse(run, [first, second], outcomes);
      const response = await pending;
      assert.equal(response.status, failing.length ? denials[failing[0]][1] : status);
      if (failing.length) assert.equal((await response.json()).error, denials[failing[0]][2]);
      assert.deepEqual(run.effects, failing.length ? [] : effects);
    });
  }
}

for (const [label, skill, expected] of [["missing skill", missingSkill, /^Skill missing$/], ["loaded skill", { id: 9, slug: "review" }, /expected string/i]]) {
  test(`skills PATCH: an invalid body with a ${label} returns the original 400`, async () => {
    const run = skillHarness("PATCH", { name: 5 });
    const pending = run.send();
    await settle();
    run.finish("skill", skill);
    const response = await pending;
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, expected);
    assert.deepEqual(run.effects, []);
  });
}
