const assert = require("node:assert/strict");
const test = require("node:test");
const { setTimeout: delay } = require("node:timers/promises");
const { loadModule } = require("./helpers/loadModule.cjs");

const userApi = loadModule("src/lib/github/userApi.ts");

function recorder() {
  const events = [];
  const track = (name, result, ms = 5) => async (input) => {
    events.push(`start ${name}`);
    await delay(ms);
    events.push(`end ${name}`);
    const value = typeof result === "function" ? result(input) : result;
    if (value instanceof Error) throw value;
    return value;
  };
  const assertOverlap = (left, right) => {
    const lastStart = Math.max(events.indexOf(`start ${left}`), events.indexOf(`start ${right}`));
    const firstEnd = Math.min(events.indexOf(`end ${left}`), events.indexOf(`end ${right}`));
    assert.ok(events.includes(`start ${left}`) && events.includes(`start ${right}`));
    assert.ok(lastStart < firstEnd, `${left} and ${right} ran one after the other: ${events.join(", ")}`);
  };
  return { track, assertOverlap };
}

function githubSettings({ board = { id: 7, status: "Normal" }, admin = { projectId: 7, teamId: "t1" }, github = {}, rows = [] } = {}) {
  const { track, assertOverlap } = recorder();
  const revocations = {};
  const revoke = (table) => track(`revoke ${table}`, ({ where, data }) => {
    revocations[table] = { where, revokedAt: data.revokedAt };
    return { count: 1 };
  });
  const installations = Object.keys(github).map((id) => ({
    id, accountLogin: `account-${id}`, accountType: "Organization", teamId: "t1", installedByUserId: 10, revokedAt: null,
  }));
  const prisma = {
    project: { findUnique: track("board", board) },
    githubInstallation: { findMany: track("installations", installations), updateMany: revoke("installations") },
    boardGithubRepository: {
      findMany: track("connected", ({ where }) => where.projectId === 7 ? rows : []),
      updateMany: revoke("connected"),
    },
  };
  const service = loadModule("src/lib/github/boardRepositories.ts", {
    "@/lib/prisma": { default: {} },
    "./userApi": userApi,
    "./installAuthority": { findBoardGithubAdmin: track("admin", admin) },
    "./appApi": { listInstallationRepositories: (id) => track(`github ${id}`, github[id].result, github[id].ms)() },
  });
  return { read: () => service.getBoardGithubSettings(10, 7, { prisma }), assertOverlap, revocations };
}

const repository = (id) => ({ id, fullName: `acme/repo-${id}`, isPrivate: true, isFork: false });

test("the board and admin checks overlap and a missing board always wins", async () => {
  const allowed = githubSettings();
  await allowed.read();
  allowed.assertOverlap("board", "admin");
  allowed.assertOverlap("connected", "installations");

  const failure = new Error("database unavailable");
  for (const admin of [null, failure]) {
    await assert.rejects(githubSettings({ board: null, admin }).read(), { status: 404, error: "not_found" });
    await assert.rejects(githubSettings({ board: { id: 7, status: "Deleted" }, admin }).read(), { status: 404, error: "not_found" });
  }
  await assert.rejects(githubSettings({ admin: null }).read(), { status: 403, error: "board_access_denied" });
  await assert.rejects(githubSettings({ admin: failure }).read(), (error) => error === failure);
  await assert.rejects(githubSettings({ board: failure, admin: null }).read(), (error) => error === failure);
});

test("installations load together, keep their order and revoke only the uninstalled ones", async () => {
  const connected = { id: "row-1", projectId: 7, repositoryId: "9", fullName: "acme/gone", provenance: "installed", installationId: "200", activatedAt: new Date(), revokedAt: null };
  const settings = githubSettings({
    rows: [connected],
    github: {
      100: { result: [repository("1"), repository("2")], ms: 40 },
      200: { result: new userApi.GithubRequestError(404), ms: 20 },
      300: { result: new userApi.GithubRequestError(503), ms: 10 },
      400: { result: [repository("3")], ms: 5 },
      500: { result: new userApi.GithubRequestError(404), ms: 5 },
    },
  });
  const result = await settings.read();

  settings.assertOverlap("github 100", "github 400");
  settings.assertOverlap("revoke installations", "revoke connected");
  assert.deepEqual(result.available.map((row) => [row.repositoryId, row.installationId]), [["1", "100"], ["2", "100"], ["3", "400"]]);
  assert.equal(result.githubUnavailable, true);
  assert.deepEqual(result.installations.map((row) => row.id), ["100", "300", "400"]);
  assert.deepEqual(result.connected, []);
  assert.deepEqual(settings.revocations.installations.where.id.in, ["200", "500"]);
  assert.deepEqual(settings.revocations.connected.where.installationId.in, ["200", "500"]);
  assert.equal(settings.revocations.installations.revokedAt, settings.revocations.connected.revokedAt);
});

const message = (id, taskId) => ({ id, taskId, type: "Comment", createdAt: "2026-12-28T10:00:00.000Z", message: null, comment: null, task: null });

async function previewArchive(rows, notificationIds) {
  const queries = [];
  const operationKeys = [];
  const findMany = async (query) => {
    queries.push(query);
    const { id, taskId } = query.where;
    return rows.filter((row) => (!id.in || id.in.includes(row.id)) && (!id.notIn || !id.notIn.includes(row.id)) && (!taskId || taskId.in.includes(row.taskId)));
  };
  const { createInboxArchiveTool } = loadModule("src/lib/ai/tools/inboxArchive.ts", {
    ai: { tool: (definition) => definition },
    "@/lib/prisma": { default: { $transaction: async (work) => work({ notification: { findMany } }) } },
    "@/lib/ai/bulkConfirmation": { requireCrossMessageConfirmation: async ({ operationKey }) => { operationKeys.push(operationKey); return "preview"; } },
    "./inboxListReceipt": { inboxListCoversBatch: async () => true, recordPendingInboxArchive: async () => undefined, readPendingInboxArchive: async () => null },
    "@/lib/realtime/server": { broadcastInboxChange: async () => undefined },
    "@/lib/ai/tools/execution": { withToolErrors: (execute) => execute },
    "@/lib/ai/tools/helpers": { sanitizeForJson: (value) => value },
  });
  const tool = createInboxArchiveTool({ sendStatus() {}, user: { id: 6 }, actingAgentId: null, confirmationSessionId: "chat", bulkPreviewsIssued: new Set() }).hypertask_inbox_archive;
  const result = await tool.execute({ notification_ids: notificationIds });
  return { result, queries, operationKeys };
}

test("messages without a ticket are archived from a single read", async () => {
  const rows = [message(1, null), message(2, null), message(3, null)];
  const { result, queries, operationKeys } = await previewArchive(rows, [2, 1]);
  assert.equal(queries.length, 1);
  assert.deepEqual(result.notification_ids, [1, 2]);
  assert.deepEqual(operationKeys, [JSON.stringify(["inbox-archive", [1, 2], rows.slice(0, 2)])]);
});

test("only siblings are read again and the merged batch stays in id order", async () => {
  const rows = [message(1, 42), message(3, 42), message(4, 42), message(5, 42), message(6, 43)];
  const { result, queries, operationKeys } = await previewArchive(rows, [5, 3]);
  assert.equal(queries.length, 2);
  assert.deepEqual([queries[1].where.id, queries[1].where.taskId], [{ notIn: [3, 5] }, { in: [42] }]);
  assert.deepEqual(result.notifications.map((row) => [row.id, row.sibling]), [[1, true], [3, false], [4, true], [5, false]]);
  assert.deepEqual(operationKeys, [JSON.stringify(["inbox-archive", [3, 5], rows.slice(0, 4)])]);
});
