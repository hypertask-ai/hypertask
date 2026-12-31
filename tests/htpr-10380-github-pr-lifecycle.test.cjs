const test = require("node:test");
const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");
const SECRET = "htpr-10380-secret", T0 = "2026-10-25T10:00:00.000Z", T5 = "2026-10-25T10:00:05.000Z";
function signedRequest(event, payload) {
  const rawBody = JSON.stringify(payload);
  const sig = "sha256=" + createHmac("sha256", SECRET).update(rawBody, "utf8").digest("hex");
  return { text: async () => rawBody, headers: { get: (k) => ({ "x-hub-signature-256": sig, "x-github-event": event })[k] ?? null } };
}
function prPayload(action = "opened", pr = {}, repo = {}) {
  const full = repo.full_name ?? "acme/old-repo";
  return {
    action, repository: { id: 456, full_name: full, private: true, fork: false, ...repo },
    pull_request: { user: { id: 3296316 }, id: 901, number: 42, title: "HTPR-10380 fix", body: null, html_url: `https://github.com/${full}/pull/42`, author_association: "OWNER", merged: false, state: "open", updated_at: T0, head: { ref: "htpr-10380", sha: "sha1" }, base: { repo: { id: 456, full_name: full } }, ...pr },
  };
}
const suitePayload = (action, suite, full = "acme/old-repo") => ({
  action, repository: { id: 456, full_name: full, private: true, fork: false },
  check_suite: { app: { id: 1, name: "CI" }, head_sha: "sha1", status: "queued", conclusion: null, updated_at: T0, pull_requests: [{ number: 42, base: { repo: { full_name: full } } }], ...suite },
});

function createHarness() {
  const state = {
    installations: [{ id: "123", teamId: "t1", installedByUserId: 10, revokedAt: null }],
    mappings: [{ id: "m1", projectId: 15, fullName: "acme/old-repo", repositoryId: "456", provenance: "installed", installationId: "123", revokedAt: null }],
    prs: [], suites: [], moves: [],
  };
  const findSuite = (w) => state.suites.find((s) => s.pullRequestId === w.pullRequestId_githubAppId.pullRequestId && s.githubAppId === w.pullRequestId_githubAppId.githubAppId) ?? null;
  const prisma = {
    project: { findUnique: async () => ({ uniqueIdentifier: "HTPR" }) },
    githubInstallation: { updateMany: async ({ where, data }) => ({ count: state.installations.filter((r) => r.id === where.id && r.revokedAt === null && Object.assign(r, data)).length }) },
    boardGithubRepository: {
      findMany: async ({ where }) => state.mappings.filter((m) => m.revokedAt === null && (!where.OR || where.OR.some((c) => (c.repositoryId && m.repositoryId === c.repositoryId) || (c.fullName && m.fullName === c.fullName)))),
      updateMany: async ({ where, data }) => ({ count: state.mappings.filter((m) => m.revokedAt === null && (!where.installationId || m.installationId === where.installationId) && (!where.repositoryId || (typeof where.repositoryId === "string" ? m.repositoryId === where.repositoryId : where.repositoryId.in?.includes(m.repositoryId))) && (!where.fullName?.not || m.fullName !== where.fullName.not) && Object.assign(m, data)).length }),
    },
    task: { findMany: async ({ where }) => (where.id.in.includes(100) ? [{ id: 100, projectId: 15, userId: 6, sectionId: 1, riskLevel: "Low" }] : []), findFirst: async () => ({ id: 100, projectId: 15, userId: 6, sectionId: 1, uniqueIndex: 10380, ticketNumber: "HTPR-10380", riskLevel: "Low" }), findUnique: async () => ({ projectId: 15, sectionId: 2, status: "Normal" }) },
    section: { findFirst: async ({ where }) => ({ id: where.section_title.equals === "QA" ? 2 : 3, section_title: where.section_title.equals }), findUnique: async () => ({ id: 1, projectId: 15, deleted: false, section_title: "Done", isDone: true, autoAssignAgentId: null }) },
    user: { findUnique: async () => ({ id: 1, email: "bot@test.invalid", displayName: "HyperAI", photoURL: null }) },
    comment: { findFirst: async () => null, create: async ({ data }) => data },
    taskPullRequest: {
      findMany: async ({ where }) => state.prs.filter((p) => (!where.OR || where.OR.some((c) => (typeof c.githubRepositoryId === "string" ? p.githubRepositoryId === c.githubRepositoryId && p.number === c.number : typeof c.repositoryOwner === "string" ? p.repositoryOwner === c.repositoryOwner && p.repositoryName === c.repositoryName && p.number === c.number : c.repositoryOwner?.not ? p.repositoryOwner !== c.repositoryOwner.not : Boolean(c.repositoryName?.not && p.repositoryName !== c.repositoryName.not)))) && (!where.githubRepositoryId || p.githubRepositoryId === where.githubRepositoryId) && (!where.number || p.number === where.number) && (!where.lifecycle || p.lifecycle === where.lifecycle)),
      findUnique: async ({ where }) => (where.id ? state.prs.find((p) => p.id === where.id) : state.prs.find((p) => { const k = where.taskId_repositoryOwner_repositoryName_number ?? where.repositoryOwner_repositoryName_number; return (!k.taskId || p.taskId === k.taskId) && p.repositoryOwner === k.repositoryOwner && p.repositoryName === k.repositoryName && p.number === k.number; })) ?? null,
      createMany: async ({ data }) => (state.prs.some((p) => p.repositoryOwner === data.repositoryOwner && p.repositoryName === data.repositoryName && p.number === data.number) ? { count: 0 } : (state.prs.push({ ...data }), { count: 1 })),
      update: async ({ where, data }) => Object.assign(state.prs.find((p) => p.id === where.id), data),
    },
    taskPullRequestCheckSuite: { findUnique: async ({ where }) => findSuite(where), upsert: async ({ where, create, update }) => { const r = findSuite(where); return r ? Object.assign(r, update) : (state.suites.push({ ...create }), create); }, findMany: async ({ where }) => state.suites.filter((s) => s.pullRequestId === where.pullRequestId && s.headSha === where.headSha) },
    $executeRaw: async (strings, ...values) => {
      const sql = Array.isArray(strings) ? strings.join("?") : "";
      if (!sql.includes('UPDATE "TaskPullRequest"')) return 0;
      const [owner, repo, , , repositoryId] = values;
      let count = 0;
      for (const p of state.prs) {
        if (p.githubRepositoryId === repositoryId && (p.repositoryOwner !== owner || p.repositoryName !== repo)) {
          p.repositoryOwner = owner;
          p.repositoryName = repo;
          p.url = `https://github.com/${owner}/${repo}/pull/${p.number}`;
          count++;
        }
      }
      return count;
    }, $queryRaw: async () => [], $transaction: async (fn) => fn(prisma),
  };
  const route = loadModule("src/app/api/webhooks/github/route.ts", {
    "@/lib/prisma": { default: prisma }, "@/utils/generateRank": { default: () => "rank" },
    "@/lib/flags": { FEATURE_FLAG_OWNER_USER_ID: 6, FEATURE_FLAG_QA_USER_ID: 985, ...stubFlags({ "htpr-7515-connect-github-per-board": true }) },
    "@/lib/realtime/server": { broadcastBoardChange: async () => {}, broadcastTaskChange: async () => {} },
    "@/utils/controllers/comments/createCommentService": { createCommentService: async () => {} },
    "@/utils/controllers/notifications/creation-service/createAndSendNotificationTaskMove": { default: async () => {} },
    "@/utils/controllers/tasks/single": { updateTaskSingle: async (u) => { state.moves.push(u.section); return { status: 200 }; } },
    "@/utils/controllers/assignees/assign": { default: async () => ({ status: 200, json: {} }) },
  });
  return { state, post: (event, payload) => route.POST(signedRequest(event, payload)) };
}
test("stale webhooks skip legacy moves; same-second merges, checks, renames, and uninstalls sync cleanly", async () => {
  const prev = process.env.GITHUB_WEBHOOK_SECRET;
  process.env.GITHUB_WEBHOOK_SECRET = SECRET;
  try {
    const h = createHarness();
    assert.equal((await h.post("pull_request", prPayload())).status, 200);
    assert.equal((await (await h.post("check_suite", suitePayload("requested", { status: "queued" }))).json()).updated, 0);
    assert.equal((await (await h.post("check_suite", suitePayload("completed", { status: "completed", conclusion: "success" }))).json()).updated, 1);
    assert.equal(h.state.prs[0].checkState, "passing");
    await h.post("check_suite", suitePayload("requested", { status: "queued" }));
    assert.equal(h.state.prs[0].checkState, "passing");
    await h.post("check_suite", suitePayload("completed", { head_sha: "sha2", status: "completed", conclusion: "failure", updated_at: T5 }));
    assert.equal(h.state.prs[0].checkState, "passing");
    await h.post("pull_request", prPayload("synchronize", { head: { ref: "htpr-10380", sha: "sha2" }, updated_at: T5 }));
    assert.equal(h.state.prs[0].checkState, "failing");
    assert.equal((await (await h.post("repository", { action: "renamed", repository: { id: 456, full_name: "acme/new-repo", private: true, fork: false } })).json()).updatedPullRequests, 1);
    assert.equal(h.state.prs[0].url, "https://github.com/acme/new-repo/pull/42");
    assert.equal((await (await h.post("pull_request", prPayload("closed", { merged: true, state: "closed", head: { ref: "htpr-10380", sha: "sha2" }, updated_at: T5 }, { full_name: "acme/final-repo" }))).json()).updated, 1);
    assert.deepEqual([h.state.prs.length, h.state.prs[0].lifecycle, h.state.mappings[0].fullName], [1, "merged", "acme/final-repo"]);
    h.state.moves.length = 0;
    assert.equal((await (await h.post("pull_request", prPayload("opened", { updated_at: T0 }, { full_name: "acme/final-repo" }))).json()).ignored, "Stale pull request event");
    assert.deepEqual(h.state.moves, []);
    assert.equal((await (await h.post("installation", { action: "deleted", installation: { id: 123 } })).json()).revokedRepositories, 1);
    assert.ok(h.state.installations[0].revokedAt instanceof Date && h.state.mappings[0].revokedAt instanceof Date);
  } finally { if (prev === undefined) delete process.env.GITHUB_WEBHOOK_SECRET; else process.env.GITHUB_WEBHOOK_SECRET = prev; }
});

test("private PR refresh uses board token and board settings survive uninstalled 404 apps", async () => {
  const { refreshTaskPullRequests } = loadModule("src/lib/pullRequests/taskPullRequests.ts", { "@/lib/prisma": { default: {} } });
  const auths = [];
  const origFetch = global.fetch;
  global.fetch = async (url, init) => {
    auths.push(init?.headers?.Authorization ?? null);
    if (init?.headers?.Authorization !== "Bearer board-tok") return new Response("nope", { status: 404 });
    if (String(url).includes("/check-runs")) return Response.json({ total_count: 1, check_runs: [{ status: "completed", conclusion: "success" }] });
    return Response.json({ id: 901, html_url: "https://github.com/acme/priv/pull/7", title: "Private", state: "closed", merged_at: T0, updated_at: T0, base: { repo: { id: 456 } }, head: { sha: "s2" } });
  };
  try {
    const [refreshed] = await refreshTaskPullRequests(100, [{ id: "p1", repositoryOwner: "acme", repositoryName: "priv", number: 7, url: "https://github.com/acme/priv/pull/7", title: "Old", lifecycle: "open", checkState: "pending", headSha: "s1", updatedAt: new Date("2026-10-25T09:00:00Z") }], {
      projectId: 15, userId: 6, now: new Date(T0),
      boardAuthorization: async (pid, parsed, uid) => (pid === 15 && uid === 6 && parsed.repository === "priv" ? "Bearer board-tok" : null),
      db: { taskPullRequest: { updateMany: async () => ({ count: 1 }), findUnique: async () => null } },
    });
    assert.deepEqual([refreshed.lifecycle, refreshed.checkState, auths.includes("Bearer board-tok")], ["merged", "passing", true]);
  } finally { global.fetch = origFetch; }
  const userApi = loadModule("src/lib/github/userApi.ts");
  const revoked = [];
  const boardRepos = loadModule("src/lib/github/boardRepositories.ts", {
    "@/lib/prisma": { default: {} }, "./userApi": userApi, "./installAuthority": { findBoardGithubAdmin: async () => ({ teamId: "t1" }) },
    "./appApi": { listInstallationRepositories: async (id) => { if (id === "100") throw new userApi.GithubRequestError(404); return [{ id: "2", fullName: "acme/alive", isPrivate: true, isFork: false }]; } },
  });
  const settings = await boardRepos.getBoardGithubSettings(10, 7, {
    prisma: {
      project: { findUnique: async () => ({ id: 7, status: "Normal" }) },
      githubInstallation: { findMany: async () => [{ id: "100", accountLogin: "dead", accountType: "Organization", teamId: "t1", installedByUserId: 10, revokedAt: null }, { id: "200", accountLogin: "live", accountType: "Organization", teamId: "t1", installedByUserId: 10, revokedAt: null }], updateMany: async ({ where }) => { revoked.push(where.id.in); return { count: 1 }; } },
      boardGithubRepository: { findMany: async ({ where }) => (where.projectId === 7 ? [{ id: "r1", projectId: 7, repositoryId: "1", fullName: "acme/dead", provenance: "installed", installationId: "100", activatedAt: new Date(), revokedAt: null }] : []), updateMany: async () => ({ count: 1 }) },
    },
  });
  assert.deepEqual([settings.githubUnavailable, revoked, settings.installations.map((i) => i.id), settings.available.map((r) => r.repositoryId), settings.connected], [false, [["100"]], ["200"], ["2"], []]);
});
