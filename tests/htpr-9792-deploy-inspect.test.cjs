const assert = require("node:assert/strict");
const { readFileSync, statSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const test = require("node:test");

const root = path.resolve(__dirname, "..");
const script = path.join(root, "scripts", "vercel-ht");
const doc = path.join(root, ".claude", "skills", "verify-qa", "reference", "ops-map", "production-build.md");

function run(args) {
  return spawnSync(script, args, { cwd: root, encoding: "utf8", timeout: 15000, env: { PATH: process.env.PATH, HOME: process.env.HOME } });
}

test("documented deployment inspection command matches the repo tool", () => {
  const text = readFileSync(doc, "utf8");
  assert.match(text, /`scripts\/vercel-ht inspect <deployment url or dpl id> --logs`/);
  assert.match(text, /vercel-deploy-log\.yml/, "the hosted read-only relay stays documented for the VPS");
});

test("documented deployment inspection command is executable and starts cleanly", () => {
  const mode = statSync(script).mode;
  assert.ok(mode & 0o111, "scripts/vercel-ht must be executable");
  const help = run(["--help"]);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /usage: vercel-ht inspect <deployment url or dpl id> --logs/);
  assert.match(help.stdout, /Read-only Vercel deployment inspection/);
});

test("inspect --logs dry-run plans only read-only GET requests", () => {
  const result = run(["inspect", "dpl_test123", "--logs", "--dry-run"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^GET https:\/\/api\.vercel\.com\/v13\/deployments\/dpl_test123\?teamId=<team>$/m);
  assert.match(result.stdout, /^GET https:\/\/api\.vercel\.com\/v3\/deployments\/dpl_test123\/events\?teamId=<team>&builds=1&limit=-1$/m);
  assert.match(result.stdout, /read-only: no requests sent/);
  assert.doesNotMatch(result.stdout, /\b(POST|PATCH|PUT|DELETE)\b/);
  assert.doesNotMatch(result.stdout, /Bearer|VERCEL_TOKEN=/);
  const source = readFileSync(script, "utf8");
  assert.match(source, /method: "GET"/);
  assert.doesNotMatch(source, /method:\s*"(POST|PATCH|PUT|DELETE)"/);
});
