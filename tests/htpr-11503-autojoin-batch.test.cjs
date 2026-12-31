const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const USER = 7;
const makeTeam = (id, projectIds, overrides = {}) => ({
  id,
  title: id,
  stripe_customer_id: `cus_${id}`,
  googleAccountId: `ga_${id}`,
  googleAccount: { userId: 1 },
  subscriptionPlan: [],
  projects: projectIds.map((projectId) => ({ id: projectId })),
  ...overrides,
});

async function autoJoin({ teams, joinedTeamIds = [], boardIds = [], status = "Accepted", loseLockAfter }) {
  const calls = [];
  const billed = [];
  const record = (name, result) => async (args) => {
    calls.push([name, args]);
    return result(args);
  };
  const assertHeld = () => {
    calls.push(["assertHeld"]);
    if (calls.some(([name]) => name === loseLockAfter)) throw new Error("lock lost");
  };
  const prisma = {
    team: {
      findMany: record("teams", () => teams),
      update: record("seats", () => ({ title: "Team", totalSeats: 2 })),
    },
    member_Team: {
      findMany: record("memberships", ({ where }) => joinedTeamIds.filter((id) => where.teamId.in.includes(id)).map((teamId) => ({ teamId }))),
      findUnique: record("recheck", () => ({ status })),
    },
    member: {
      findMany: record("boards", ({ where }) => boardIds.filter((id) => where.projectId.in.includes(id)).map((projectId) => ({ projectId }))),
      createMany: record("addBoards", ({ data }) => ({ count: data.length })),
    },
  };
  const { default: autoJoinByEmailDomain } = loadModule("src/utils/controllers/users/autoJoinByEmailDomain.ts", {
    "@prisma/client": { LogType: { Team: "Team" }, Status: { Normal: "Normal" } },
    "@/lib/auth/emailDomain": { domainOfEmail: (email) => email.split("@")[1] },
    "@/lib/constants/constants": { isSubscriptionActive: (value) => value === "active" },
    "@/lib/prisma": { default: prisma },
    "@/lib/seatBillingLock": { withTeamSeatBillingLock: (_teamId, work) => work(assertHeld) },
    "@/lib/syncSeatBilling": {
      mutateAndSyncSeatBilling: async (teamId, work) => {
        const { sync } = await work(() => {});
        billed.push([teamId, sync]);
      },
    },
    "@/lib/teamMembership": { ensureTeamMembership: async () => ({ member: { user: { displayName: "New" } }, created: true }) },
    "../logs/createLog": { default: () => {} },
  });
  const error = await autoJoinByEmailDomain(USER, "new@acme.test").then(() => null, (reason) => reason.message);
  const argsOf = (name) => calls.filter(([call]) => call === name).map(([, args]) => args);
  return { argsOf, billed, error, names: calls.map(([name]) => name) };
}

test("teams load in one join and memberships in one batch that skips joined and owned teams", async () => {
  const { argsOf, billed, error } = await autoJoin({
    teams: [makeTeam("a", [1]), makeTeam("joined", [2]), makeTeam("owned", [3], { googleAccount: { userId: USER } }), makeTeam("b", [4])],
    joinedTeamIds: ["joined"],
  });
  assert.equal(error, null);
  assert.equal(argsOf("teams")[0].relationLoadStrategy, "join");
  assert.deepEqual(argsOf("memberships"), [
    { where: { userId: USER, teamId: { in: ["a", "joined", "b"] }, status: "Accepted" }, select: { teamId: true } },
  ]);
  assert.deepEqual(billed, [["a", true], ["b", true]]);
});

test("only missing boards are added, in one write fenced by the lock", async () => {
  const { argsOf, names } = await autoJoin({ teams: [makeTeam("a", [1, 2, 3])], boardIds: [2] });
  assert.deepEqual(argsOf("boards"), [
    { where: { userId: USER, projectId: { in: [1, 2, 3] }, agentId: null }, select: { projectId: true } },
  ]);
  assert.deepEqual(argsOf("addBoards"), [
    { data: [{ userId: USER, projectId: 1 }, { userId: USER, projectId: 3 }], skipDuplicates: true },
  ]);
  assert.deepEqual(names.slice(names.indexOf("boards")), ["boards", "assertHeld", "addBoards", "assertHeld"]);
});

test("a lock lost during the board read stops the board write", async () => {
  const { argsOf, error } = await autoJoin({ teams: [makeTeam("a", [1])], loseLockAfter: "boards" });
  assert.equal(error, "lock lost");
  assert.equal(argsOf("addBoards").length, 0);
});

test("needless reads and writes are skipped", async () => {
  const owned = await autoJoin({ teams: [makeTeam("owned", [1], { googleAccount: { userId: USER } })] });
  assert.deepEqual(owned.names, ["teams"]);
  const allJoined = await autoJoin({ teams: [makeTeam("a", [1, 2])], boardIds: [1, 2] });
  assert.equal(allJoined.argsOf("addBoards").length, 0);
  const noBoards = await autoJoin({ teams: [makeTeam("a", [])] });
  assert.equal(noBoards.argsOf("boards").length, 0);
  const removed = await autoJoin({ teams: [makeTeam("a", [1])], status: "Pending" });
  assert.equal(removed.argsOf("boards").length, 0);
});
