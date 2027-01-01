const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const USER_ID = 7;
const PROJECT_ID = 15;
const TEAM_ID = "team-a";
const installation = {
  id: "9001",
  appId: "42",
  accountId: "501",
  accountLogin: "octo-org",
  accountType: "Organization",
  suspended: false,
};

class PrismaClientKnownRequestError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function setup({ admin = { projectId: PROJECT_ID, teamId: TEAM_ID }, existing = null, createError = null } = {}) {
  const calls = { create: [], update: [] };
  const tx = {
    githubInstallation: {
      findUnique: async () => existing,
      update: async (args) => {
        calls.update.push(args);
        return { id: args.where.id };
      },
      create: async (args) => {
        calls.create.push(args);
        if (createError) throw createError;
        return { id: args.data.id };
      },
    },
  };
  const { adoptGithubInstallation } = loadModule("src/lib/github/adoptInstallation.ts", {
    "@prisma/client": { Prisma: { PrismaClientKnownRequestError } },
    "@/lib/prisma": { default: { $transaction: async (run) => run(tx) } },
    "./installAuthority": { findBoardGithubAdmin: async () => admin },
  });
  const adopt = () =>
    adoptGithubInstallation({ installation, projectId: PROJECT_ID, teamId: TEAM_ID, userId: USER_ID });
  return { adopt, calls };
}

test("a new installation is created and returns only its id", async () => {
  const { adopt, calls } = setup();
  assert.equal(await adopt(), "connected");
  assert.deepEqual(calls.update, []);
  assert.deepEqual(calls.create, [{
    data: {
      id: "9001",
      teamId: TEAM_ID,
      accountId: "501",
      accountType: "Organization",
      accountLogin: "",
      installedByUserId: USER_ID,
    },
    select: { id: true },
  }]);
});

test("reconnecting the same team updates the installation and returns only its id", async () => {
  const { adopt, calls } = setup({ existing: { teamId: TEAM_ID } });
  assert.equal(await adopt(), "connected");
  assert.deepEqual(calls.create, []);
  assert.deepEqual(calls.update, [{
    where: { id: "9001" },
    data: {
      accountId: "501",
      accountType: "Organization",
      installedByUserId: USER_ID,
      revokedAt: null,
    },
    select: { id: true },
  }]);
});

test("an installation bound to another team is never written", async () => {
  const { adopt, calls } = setup({ existing: { teamId: "team-b" } });
  assert.equal(await adopt(), "installation_bound_elsewhere");
  assert.deepEqual(calls, { create: [], update: [] });
});

test("a caller without admin access on the board's team is never written", async () => {
  for (const admin of [null, { projectId: PROJECT_ID, teamId: "team-b" }]) {
    const { adopt, calls } = setup({ admin });
    assert.equal(await adopt(), "board_access_denied");
    assert.deepEqual(calls, { create: [], update: [] });
  }
});

test("losing a create race reports the installation as bound elsewhere", async () => {
  const { adopt } = setup({ createError: new PrismaClientKnownRequestError("P2002") });
  assert.equal(await adopt(), "installation_bound_elsewhere");
});

test("an unexpected write failure is rethrown", async () => {
  const failure = new Error("database offline");
  const { adopt } = setup({ createError: failure });
  await assert.rejects(adopt(), failure);
});
