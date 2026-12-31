const assert = require("node:assert/strict");
const test = require("node:test");
const { setImmediate: nextTurn } = require("node:timers/promises");
const { loadModule } = require("./helpers/loadModule.cjs");

const row = (id, fullName) => ({
  id: `row-${id}`, projectId: 7, repositoryId: id, fullName, installationId: "123",
  provenance: "installed", activatedAt: new Date(0), revokedAt: null,
});

function harness({ rows = [row("456", "acme/api")], tx: outcomes = {} } = {}) {
  const calls = [];
  const peaks = [];
  let inFlight = 0;
  const query = (name, fallback) => async () => {
    calls.push(name);
    inFlight += 1;
    peaks.push(inFlight);
    await nextTurn();
    inFlight -= 1;
    const outcome = name in outcomes ? outcomes[name] : fallback;
    if (outcome instanceof Error) throw outcome;
    return outcome;
  };
  const admin = { projectId: 7, teamId: "team-a" };
  const installations = [{ id: "123", installedByUserId: 10 }];
  const board = { id: 7, status: "Normal" };
  const latest = query("latest", rows);
  const reservations = query("reservations", []);
  const tx = {
    findAdmin: query("admin", admin),
    project: { findUnique: async () => board },
    githubInstallation: { findMany: query("installations", installations) },
    boardGithubRepository: {
      findMany: ({ where }) => typeof where.projectId === "number" ? latest() : reservations(),
      updateMany: query("revoke", { count: 1 }),
      create: ({ data }) => query(`create${data.repositoryId}`, data)(),
    },
  };
  const db = {
    findAdmin: async () => admin,
    project: { findUnique: async () => board },
    githubInstallation: { findMany: async () => installations },
    boardGithubRepository: { findMany: async ({ where }) => typeof where.projectId === "number" ? rows : [] },
    $transaction: async (run, options) => {
      assert.equal(options.isolationLevel, "Serializable");
      return run(tx);
    },
  };
  const service = loadModule("src/lib/github/boardRepositories.ts", {
    "@/lib/prisma": { default: db },
    "./installAuthority": { findBoardGithubAdmin: (_userId, _projectId, client) => client.findAdmin() },
    "./userApi": { GithubRequestError: class extends Error {} },
    "./appApi": { listInstallationRepositories: async () => [
      { id: "789", fullName: "acme/web", isPrivate: false, isFork: false },
      { id: "790", fullName: "acme/docs", isPrivate: false, isFork: false },
      { id: "999", fullName: "acme/api", isPrivate: false, isFork: false },
    ] },
  });
  const save = async (repositoryIds) => {
    const { version } = await service.getBoardGithubSettings(10, 7);
    return service.saveBoardGithubRepositories(10, 7, { repositoryIds, version });
  };
  return { save, calls, peaks };
}

test("saving overlaps each independent transaction phase", async () => {
  const h = harness();
  await h.save(["789", "790"]);
  assert.deepEqual(h.calls, ["admin", "latest", "installations", "reservations", "revoke", "create789", "create790"]);
  assert.deepEqual(h.peaks, [1, 2, 1, 2, 1, 2, 3]);
});

test("a replacement repository with the same name waits for the old one to be revoked", async () => {
  const h = harness();
  await h.save(["999", "789"]);
  assert.deepEqual(h.calls.slice(4), ["revoke", "create999", "create789"]);
  assert.deepEqual(h.peaks.slice(4), [1, 1, 2]);
});

const stale = [row("1", "acme/changed")];
const taken = [{ ...row("789", "acme/web"), projectId: 8 }];
const elsewhere = [{ id: "555", installedByUserId: 10 }];
const lostTeam = { projectId: 7, teamId: "team-b" };
const failed = (code) => Object.assign(new Error("query failed"), { code });
for (const [name, tx, status, error, repositoryIds] of [
  ["lost admin access beats a stale board", { admin: null, latest: stale }, 403, "board_access_denied"],
  ["lost admin access beats a failed board read", { admin: null, latest: failed("P2034") }, 403, "board_access_denied"],
  ["a team change beats a stale board", { admin: lostTeam, latest: stale }, 403, "board_access_denied"],
  ["a changed board is stale", { latest: stale }, 409, "stale"],
  ["a serialization conflict is stale", { latest: failed("P2034") }, 409, "stale"],
  ["a missing installer beats a conflict", { installations: [], reservations: taken }, 403, "not_installer"],
  ["a missing repository beats a conflict", { installations: elsewhere, reservations: taken }, 403, "repo_not_installed", ["789"]],
  ["a repository on another board conflicts", { reservations: taken }, 409, "repo_on_other_board", ["789"]],
]) {
  test(`${name} and nothing is written`, async () => {
    const h = harness({ tx });
    await assert.rejects(h.save(["789"]), (caught) => {
      assert.deepEqual([caught.status, caught.error, caught.repositoryIds], [status, error, repositoryIds]);
      return true;
    });
    assert.deepEqual(h.calls.filter((call) => /revoke|create/.test(call)), []);
  });
}

test("a write that loses a uniqueness race reports the repository as taken", async () => {
  const h = harness({ tx: { create789: failed("P2002") } });
  await assert.rejects(h.save(["789"]), { status: 409, error: "repo_on_other_board", repositoryIds: ["789"] });
});
