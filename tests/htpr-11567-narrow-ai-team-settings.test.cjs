const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const OWNER = 10;
const ID_ONLY = { id: true };
const scope = { section: "members", projectId: 1 };
const operation = { id: "op", action: "apply" };
const receiptData = { id: "op", userId: OWNER, proposalId: "p1", action: "apply" };

async function apply({ change, before, after, target = null }) {
  const writes = [];
  const record = (name) => async (args) => {
    writes.push([name, args]);
    return { id: "row" };
  };
  const tx = {
    label: {
      findFirst: async ({ where }) => (where.project ? target : null),
      create: record("label.create"),
      update: record("label.update"),
    },
    aiSettingOperation: { create: record("receipt") },
    logs: { create: record("audit") },
  };
  const prisma = {
    project: { findFirst: async ({ select }) => (select.teamId ? { teamId: "t1" } : { id: 1, title: "Board", ownerId: OWNER }) },
    $transaction: async (work) => work(tx),
  };
  const { applyTeamSettingChange } = loadModule("src/lib/ai/settings/team.ts", {
    "@prisma/client": { InviteStatus: { Accepted: "Accepted" }, LogType: { Team: "Team" }, Status: { Normal: "Normal" } },
    "@/lib/prisma": { default: prisma },
    "@/lib/flags": stubFlags({ "htpr-7769-ai-team-settings": true }),
    "@/lib/realtime/server": { broadcastBoardChange: async () => {} },
    "@/lib/mcp/managementKeyTeamScope": { getManagementKeyTeam: async () => ({ id: "t1", title: "One", isOwner: true, accessBinding: "grant" }) },
    "@/utils/controllers/projects/setMemberRole": { default: async () => ({ status: 200, json: {} }) },
    "@/utils/controllers/teams/leave": {
      leaveTeam: async (_team, _target, _actor, onRemoved) => {
        await onRemoved(tx);
        return { status: 200, json: {} };
      },
    },
  });
  const proposal = { id: "p1", userId: OWNER, label: "Setting", change, before, after, teamGrant: { teamId: "t1", accessBinding: "grant", expiresAt: Date.now() + 60_000 } };
  await applyTeamSettingChange(proposal, scope, false, operation);
  return { names: writes.map(([name]) => name), args: Object.fromEntries(writes) };
}

function assertRecorded({ receipt, audit }, from, to) {
  assert.deepEqual(receipt, { data: receiptData, select: ID_ONLY });
  assert.deepEqual(audit.select, ID_ONLY);
  assert.equal(audit.data.LoggedById, OWNER);
  const log = JSON.parse(audit.data.log);
  assert.deepEqual([log.from, log.to, log.teamId, log.proposalId], [from, to, "t1", "p1"]);
}

test("creating a label reads back only ids", async () => {
  const { names, args } = await apply({ change: { kind: "team-label", value: "Bug" }, before: "No label", after: "Bug" });
  assert.deepEqual(names, ["label.create", "receipt", "audit"]);
  assert.deepEqual(args["label.create"], { data: { projectId: 1, value: "Bug" }, select: ID_ONLY });
  assertRecorded(args, "No label", "Bug");
});

test("renaming a label reads back only ids", async () => {
  const { names, args } = await apply({
    change: { kind: "team-label", labelId: "l1", value: "Defect" },
    before: "Bug",
    after: "Defect",
    target: { id: "l1", projectId: 1 },
  });
  assert.deepEqual(names, ["label.update", "receipt", "audit"]);
  assert.deepEqual(args["label.update"], { where: { id: "l1" }, data: { value: "Defect" }, select: ID_ONLY });
  assertRecorded(args, "Bug", "Defect");
});

test("removing a member records a receipt and audit entry that read back only ids", async () => {
  const { names, args } = await apply({ change: { kind: "team-member", targetUserId: 20, value: "Removed" }, before: "Member", after: "Removed" });
  assert.deepEqual(names, ["receipt", "audit"]);
  assertRecorded(args, "Member", "Removed");
});
