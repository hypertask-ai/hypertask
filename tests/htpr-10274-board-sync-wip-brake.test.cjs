const test = require("node:test");
const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = require("node:fs");
const path = require("node:path");
const { tmpdir } = require("node:os");
const { spawnSync } = require("node:child_process");
const { loadModule } = require("./helpers/loadModule.cjs");
const root = path.resolve(__dirname, ".."), secret = "webhook-test-secret";
function payload() {
  return {
    action: "closed", repository: { id: 123, full_name: "hypertask-ai/hypertask", private: false, fork: false },
    pull_request: {
      user: { id: 3296316 }, id: 4154, number: 4154, title: "HTPR-9949 [IMPROVE] closed unmerged", body: null,
      html_url: "https://github.com/hypertask-ai/hypertask/pull/4154", merged: false, state: "closed",
      updated_at: "2026-09-02T06:00:00.000Z", head: { ref: "agent/htpr-9949", sha: "abc123" }, base: { repo: { id: 123, full_name: "hypertask-ai/hypertask" } },
    },
  };
}
async function deliver({ column, openPullRequests }) {
  const moves = [], sectionTitles = [];
  const prisma = {
    project: { findUnique: async () => ({ uniqueIdentifier: "HTPR" }) },
    section: {
      findUnique: async () => ({ section_title: column }),
      findFirst: async ({ where }) => (sectionTitles.push(where.section_title.equals), { id: 4400, section_title: where.section_title.equals }),
    },
    taskPullRequest: { count: async () => openPullRequests },
    task: { findMany: async () => [{ id: 36637, projectId: 15, userId: 6, sectionId: 4309, riskLevel: "Low" }], findFirst: async () => null },
    user: { findUnique: async () => ({ id: 1, email: "bot@example.invalid", displayName: "HyperAI", photoURL: null }) },
  };
  const route = loadModule("src/app/api/webhooks/github/route.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/github/boardRepositoryRouting": {
      lookupBoardForGithubRepository: async () => ({ boardId: 15, mapping: { projectId: 15, fullName: "hypertask-ai/hypertask" } }),
    },
    "@/lib/realtime/server": { broadcastBoardChange: async () => {}, broadcastTaskChange: async () => {} },
    "@/utils/generateRank": { default: () => "rank" },
    "@/lib/pullRequests/syncTaskPullRequests": {
      syncCheckSuiteFromWebhook: async () => ({ updated: 0, taskIds: [] }),
      syncPullRequestFromWebhook: async () => ({ linked: 1, updated: 1, taskIds: [36637] }),
    },
    "@/utils/controllers/comments/createCommentService": { createCommentService: async () => {} },
    "@/utils/controllers/notifications/creation-service/createAndSendNotificationTaskMove": { default: async () => {} },
    "@/utils/controllers/tasks/single": { updateTaskSingle: async (update) => (moves.push(update), { status: 200 }) },
    "@/utils/controllers/assignees/assign": { default: async () => ({ status: 200, json: {} }) },
  });
  const rawBody = JSON.stringify(payload());
  const response = await route.POST({
    text: async () => rawBody,
    headers: { get: (name) => ({ "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(rawBody, "utf8").digest("hex")}`, "x-github-event": "pull_request" })[name] ?? null },
  });
  return { body: await response.json(), moves, sectionTitles };
}
function vccRun({ review = [], qa = [], args, env = {}, readFails = false }) {
  const home = mkdtempSync(path.join(tmpdir(), "htpr-10274-"));
  const bin = path.join(home, ".local/bin"), ship = path.join(home, ".agents/skills/ship/scripts");
  mkdirSync(bin, { recursive: true });
  mkdirSync(ship, { recursive: true });
  const cards = (list) => JSON.stringify({ success: true, tasks: list.map((n) => ({ ticketNumber: `HTPR-${n}` })) });
  const files = {
    [path.join(bin, "hypertask")]: '#!/bin/sh\necho "hypertask $*"\n',
    [path.join(ship, "ship-identity")]: "#!/bin/sh\nprintf 'WIP Brake Agent\\t%s/token\\n' \"$HOME\"\n",
    [path.join(home, "wip-read")]: readFails ? "#!/bin/sh\nexit 1\n"
      : `#!/bin/sh\ncase "$1" in 'AI Review') printf '%s' '${cards(review)}' ;; QA) printf '%s' '${cards(qa)}' ;; esac\n`,
  };
  for (const [file, content] of Object.entries(files)) writeFileSync(file, content, { mode: 0o755 });
  writeFileSync(path.join(home, "token"), "test-token\n");
  const result = spawnSync(path.join(root, ".claude/skills/vcc/bin/vcc"), args, {
    encoding: "utf8",
    env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, SHIP_SESSION_NAME: "WIP Brake Test", VCC_WIP_READ: path.join(home, "wip-read"), HT_TOKEN: "test-token", ...env },
  });
  rmSync(home, { recursive: true, force: true });
  return result;
}
const create = ["task", "create", "--project", "15", "--title", "Next", "--labels", "brain-light"];
const four = { review: [9001, 9002, 9003], qa: [9004] };
test("a closed unmerged pull request returns a review card to In Progress", async () => {
  process.env.GITHUB_WEBHOOK_SECRET = secret;
  const moved = await deliver({ column: "AI Review", openPullRequests: 0 });
  assert.equal(moved.body.moved, 1);
  assert.deepEqual(moved.sectionTitles, ["In Progress"]);
  assert.equal(moved.moves[0].section, "In Progress");
  assert.deepEqual((await deliver({ column: "Valentin Review", openPullRequests: 0 })).sectionTitles, ["In Progress"]);
  const stillOpen = await deliver({ column: "AI Review", openPullRequests: 1 });
  assert.equal(stillOpen.body.moved, 0);
  assert.deepEqual(stillOpen.sectionTitles, []);
  for (const column of ["QA", "Done", "Backlog"]) {
    const skipped = await deliver({ column, openPullRequests: 0 });
    assert.equal(skipped.body.moved, 0, column);
    assert.deepEqual(skipped.sectionTitles, [], column);
  }
});
test("vcc brakes task writes while the agent holds more than three review cards", () => {
  const blocked = vccRun({ ...four, args: create });
  assert.equal(blocked.status, 4);
  for (const ticket of ["HTPR-9001", "HTPR-9002", "HTPR-9003", "HTPR-9004"]) assert.match(blocked.stderr, new RegExp(ticket));
  for (const word of ["AI Review", "QA", "VCC_ALLOW_WIP_OVERFLOW=1"]) assert.match(blocked.stderr, new RegExp(word));
  assert.equal(vccRun({ ...four, args: ["task", "move", "HTPR-9100", "In Progress"] }).status, 4);
  const resumed = vccRun({ ...four, args: ["task", "move", "htpr-9001", "In Progress"] });
  assert.equal(resumed.status, 0);
  assert.match(resumed.stdout, /hypertask task move htpr-9001 In Progress/);
  assert.equal(vccRun({ review: [9001, 9002], qa: [9003], args: ["task", "move", "HTPR-9100", "In Progress"] }).status, 0);
  assert.equal(vccRun({ ...four, args: ["task", "move", "HTPR-9100", "QA"] }).status, 0);
  const allowed = vccRun({ review: [9001], qa: [9002], args: create });
  assert.equal(allowed.status, 0);
  assert.match(allowed.stdout, /hypertask task create/);
  assert.equal(vccRun({ ...four, args: create, env: { VCC_ALLOW_WIP_OVERFLOW: "1" } }).status, 0);
  assert.equal(vccRun({ review: [9001], args: create, env: { VCC_WIP_LIMIT: "0" } }).status, 4);
  assert.equal(vccRun({ ...four, args: create, readFails: true }).status, 0);
});
