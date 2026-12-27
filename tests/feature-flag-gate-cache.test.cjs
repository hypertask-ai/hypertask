process.env.FEATURE_FLAG_TYPESCRIPT_PATH = require.resolve("typescript");
const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");

const scriptUrl = pathToFileURL(path.resolve(__dirname, "../.github/scripts/feature-flag-gate.mjs")).href;
const ROUTE = "src/app/api/billing/route.ts";
const TITLE = "HTPR-1 [FEATURE] server behavior";
const UNGATED = 'export async function execute(userId) { return "new"; }\n';
const GATED = 'import { isFeatureEnabled } from "@/lib/flags";\nimport { OTHER_FLAG } from "@/lib/flags/keys";\nexport async function execute(userId) { return await isFeatureEnabled(OTHER_FLAG, userId) ? "new" : "old"; }\n';

function writeFile(dir, relative, content) {
  const full = path.join(dir, relative);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

function makeRepo(t, route) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flag-gate-cache-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, {
    cwd: dir, encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: os.devNull },
  }).trim();
  git("init", "-q", "--initial-branch=main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  writeFile(dir, "src/lib/flags/keys.ts", 'export const OTHER_FLAG = "htpr-1-other";\n');
  writeFile(dir, "src/lib/flags.ts", 'import { OTHER_FLAG } from "@/lib/flags/keys";\nconst FEATURE_FLAG_DEFINITIONS = [\n  { key: OTHER_FLAG, description: "fixture" },\n];\nconst DEFAULT_FEATURE_FLAG_MODE = "OWNER_AND_QA";\n');
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  writeFile(dir, ROUTE, route);
  git("add", "-A");
  git("commit", "-q", "-m", "server");
  return { dir, git };
}

async function evaluateIn(dir, baseSha = "HEAD~1", headSha = "HEAD") {
  const { evaluate } = await import(scriptUrl);
  const original = process.cwd();
  process.chdir(dir);
  try {
    return evaluate({ title: TITLE, baseSha, headSha });
  } finally {
    process.chdir(original);
  }
}

test("identical refs in different repositories never share cached git reads", async (t) => {
  for (const [route, pass] of [[UNGATED, false], [GATED, true], [UNGATED, false]]) {
    const { dir, git } = makeRepo(t, route);
    const result = await evaluateIn(dir);
    assert.equal(result.pass, pass, result.reason);
    assert.match(result.reason, pass ? /htpr-1-other/ : /without a ticket-specific feature flag/);
    assert.deepEqual(await evaluateIn(dir, git("rev-parse", "HEAD~1"), git("rev-parse", "HEAD")), result);
  }
});

test("a moved ref is read again by the next evaluation, even after an error", async (t) => {
  const { dir, git } = makeRepo(t, UNGATED);
  assert.equal((await evaluateIn(dir)).pass, false);
  await assert.rejects(evaluateIn(dir, "HEAD~1", "refs/heads/later"));
  writeFile(dir, ROUTE, GATED);
  git("add", "-A");
  git("commit", "-q", "--amend", "-m", "server");
  git("branch", "later");
  assert.equal((await evaluateIn(dir)).pass, true);
  assert.equal((await evaluateIn(dir, "HEAD~1", "refs/heads/later")).pass, true);
});
