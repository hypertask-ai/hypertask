const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const OWNER = 10;
const NO_LABEL = "No label";
const scope = { section: "members", projectId: 1 };
const operation = { id: "op", action: "apply" };
const settle = () => new Promise((resolve) => setImmediate(resolve));

async function apply({ change, before, after, results = {}, failing = [], undo = false }) {
  const calls = [];
  const inFlight = new Map();
  const waves = [];
  const pending = [];
  const gated = (name) => (args) => {
    calls.push([name, args]);
    inFlight.set(name, (inFlight.get(name) ?? 0) + 1);
    return new Promise((resolve, reject) => pending.push(() => {
      inFlight.set(name, inFlight.get(name) - 1);
      if (failing.includes(name)) reject(new Error(`${name} failed`));
      else resolve(results[name] === undefined ? { id: "row" } : results[name]);
    }));
  };
  const tx = {
    label: {
      findFirst: (args) => gated(args.where.project ? "target" : "duplicate")(args),
      create: gated("create"),
      update: gated("update"),
      deleteMany: gated("remove"),
    },
    aiSettingOperation: { create: gated("receipt") },
    logs: { create: gated("audit") },
  };
  const prisma = {
    project: { findFirst: async (args) => (args.select.teamId ? { teamId: "t1" } : gated("board")(args)) },
    $transaction: async (work) => work(tx),
  };
  const { applyTeamSettingChange } = loadModule("src/lib/ai/settings/team.ts", {
    "@prisma/client": { InviteStatus: { Accepted: "Accepted" }, LogType: { Team: "Team" }, Status: { Normal: "Normal" } },
    "@/lib/prisma": { default: prisma },
    "@/lib/flags": stubFlags({ "htpr-7769-ai-team-settings": true }),
    "@/lib/realtime/server": { broadcastBoardChange: async () => {} },
    "@/lib/mcp/managementKeyTeamScope": { getManagementKeyTeam: async () => ({ id: "t1", title: "One", isOwner: true, accessBinding: "grant" }) },
    "@/utils/controllers/projects/setMemberRole": { default: async () => ({ status: 200, json: {} }) },
    "@/utils/controllers/teams/leave": { leaveTeam: async (_team, _target, _actor, onRemoved) => { await onRemoved(tx); return { status: 200, json: {} }; } },
  });
  const proposal = { id: "p1", userId: OWNER, label: "Setting", change, before, after, teamGrant: { teamId: "t1", accessBinding: "grant", expiresAt: Date.now() + 60_000 } };
  const outcome = applyTeamSettingChange(proposal, scope, undo, operation).then(() => null, (error) => error.message);
  for (await settle(); pending.length; await settle()) {
    waves.push([...inFlight].filter(([, count]) => count > 0).map(([name]) => name).sort().join(" "));
    pending.splice(0).reverse().forEach((release) => release());
  }
  return { waves, calls, error: await outcome };
}

const member = { change: { kind: "team-member", targetUserId: 20, value: "Removed" }, before: "Member", after: "Removed" };
const create = { change: { kind: "team-label", value: "Bug" }, before: NO_LABEL, after: "Bug", results: { board: { id: 1 }, duplicate: null } };
const rename = { change: { kind: "team-label", labelId: "l1", value: "Defect" }, before: "Bug", after: "Defect", results: { target: { id: "l1", projectId: 1 }, duplicate: null } };

test("member removal writes its receipt and audit entry together", async () => {
  const { waves, calls, error } = await apply(member);
  assert.equal(error, null);
  assert.deepEqual(waves, ["audit receipt"]);
  const { receipt, audit } = Object.fromEntries(calls);
  assert.deepEqual(receipt.data, { id: "op", userId: OWNER, proposalId: "p1", action: "apply" });
  assert.deepEqual([JSON.parse(audit.data.log).from, JSON.parse(audit.data.log).to], ["Member", "Removed"]);
});

test("label create and rename overlap their checks, then their receipt and audit", async () => {
  const created = await apply(create);
  assert.deepEqual([created.error, created.waves], [null, ["board duplicate", "create", "audit receipt"]]);
  assert.deepEqual(created.calls.find(([name]) => name === "create")[1], { data: { projectId: 1, value: "Bug" }, select: { id: true } });
  const renamed = await apply(rename);
  assert.deepEqual([renamed.error, renamed.waves], [null, ["duplicate target", "update", "audit receipt"]]);
  assert.deepEqual(renamed.calls.find(([name]) => name === "update")[1], { where: { id: "l1" }, data: { value: "Defect" }, select: { id: true } });
});

test("undoing a new label skips the duplicate check and still refuses a label in use", async () => {
  const undo = { ...create, undo: true, results: { target: { id: "l1", projectId: 1 }, remove: { count: 1 } } };
  assert.deepEqual((await apply(undo)).waves, ["target", "remove", "audit receipt"]);
  const inUse = await apply({ ...undo, results: { ...undo.results, remove: { count: 0 } } });
  assert.match(inUse.error, /now on tickets/);
  assert.deepEqual(inUse.waves, ["target", "remove"]);
});

test("a missing label or board is reported before any duplicate result", async () => {
  for (const extra of [{}, { failing: ["duplicate"] }]) {
    const stale = await apply({ ...rename, ...extra, results: { target: null, duplicate: { id: "l2" } } });
    assert.match(stale.error, /label changed since the preview/);
    const noBoard = await apply({ ...create, ...extra, results: { board: null, duplicate: { id: "l2" } } });
    assert.match(noBoard.error, /Board not found on the team/);
    assert.deepEqual([stale.waves, noBoard.waves], [["duplicate target"], ["board duplicate"]]);
  }
});

test("a duplicate label stops the change and a failed receipt fails it", async () => {
  const duplicate = await apply({ ...create, results: { board: { id: 1 }, duplicate: { id: "l2" } } });
  assert.match(duplicate.error, /already exists on this board/);
  assert.deepEqual(duplicate.waves, ["board duplicate"]);
  assert.equal((await apply({ ...rename, failing: ["receipt"] })).error, "receipt failed");
});
