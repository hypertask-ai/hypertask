const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const root = path.resolve(__dirname, "..");
const gate = path.join(root, "scripts/check-no-archived-repo.mjs");
const load = () => import(pathToFileURL(gate).href);

const files = (entries) => Object.keys(entries);
const read = (entries) => (file) => entries[file];

test("the live repository names no archived repository outside docs and fixtures", async () => {
  const { check } = await load();
  assert.deepEqual(check(), []);
});

test("the gate passes the live repository through its command line", async () => {
  assert.equal(execFileSync(process.execPath, ["scripts/check-no-archived-repo.mjs"], {
    cwd: root, encoding: "utf8", timeout: 120000,
  }), "");
});

test("a workflow or script pointing at the archived repository fails with the fix", async () => {
  const { problems } = await load();
  const seeded = {
    ".github/workflows/clone-archive.yml": "jobs:\n  clone:\n    steps:\n      - run: git clone https://github.com/hypertask-ai/hypertasks.git\n",
    "scripts/clone-archive.mjs": "const remote = 'git@github.com:valentinyeo/hypertasks.git';\nexport default remote;\n",
  };
  const found = problems(files(seeded), read(seeded));
  assert.equal(found.length, 2, found.join("\n"));
  assert.match(found[0], /^\.github\/workflows\/clone-archive\.yml:4 names the archived repository hypertask-ai\/hypertasks\. /);
  assert.match(found[0], /Use `hypertask-ai\/hypertask` instead of the archived `hypertask-ai\/hypertasks`/);
  assert.match(found[1], /^scripts\/clone-archive\.mjs:1 names the archived repository valentinyeo\/hypertasks\. /);
});

test("documents and negative fixtures that name the ban stay allowed", async () => {
  const { problems } = await load();
  const seeded = {
    "AGENTS.md": "- Never use the archived `hypertask-ai/hypertasks` repository.",
    "docs/board-sync-contract-v1.md": "https://github.com/valentinyeo/hypertasks/pull/2571",
    "tests/context-pack.test.cjs": "'https://github.com/valentinyeo/hypertasks/pull/1703'",
  };
  assert.deepEqual(problems(files(seeded), read(seeded)), []);
});

test("the live hypertask repository and other plural names are not flagged", async () => {
  const { problems } = await load();
  const seeded = {
    "scripts/clone-live.mjs": "git clone https://github.com/hypertask-ai/hypertask.git\n",
    "scripts/other-repos.mjs": "const list = ['hypertask-ai/hypertask', 'acme/hypertasks-two'];\n",
  };
  assert.deepEqual(problems(files(seeded), read(seeded)), []);
});
