const assert = require("node:assert/strict");
const { mkdirSync, mkdtempSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const {
  loadPlaywright,
  playwrightCandidates,
  resolvePlaywright,
} = require("../.claude/skills/verify-hypertask/bin/lib/playwright-runtime.cjs");
const { connect } = require("../.claude/skills/verify-hypertask/bin/lib/session.cjs");

function sandbox() {
  const root = mkdtempSync(path.join(tmpdir(), "qa-playwright-runtime-"));
  const repo = path.join(root, "repo");
  const home = path.join(root, "home");
  mkdirSync(repo, { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(repo, "package.json"), JSON.stringify({ devDependencies: { "@playwright/test": "^1.64.1" } }));
  return { root, repo, home };
}

function install(modules, marker) {
  const dir = path.join(modules, "playwright");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "playwright", main: "index.js" }));
  writeFileSync(path.join(dir, "index.js"), `module.exports = { marker: ${JSON.stringify(marker)} };`);
  return dir;
}

function installBrowser(modules, marker) {
  const dir = install(modules, marker);
  writeFileSync(
    path.join(dir, "index.js"),
    `module.exports = { chromium: { connectOverCDP: async (url) => ({ marker: ${JSON.stringify(marker)}, url, contexts: () => [{ pages: () => [{}] }] }) } };`,
  );
  return dir;
}

async function connectWith(env, session) {
  const run = mkdtempSync(path.join(tmpdir(), "qa-playwright-session-"));
  mkdirSync(path.join(run, "session"), { recursive: true });
  writeFileSync(path.join(run, "session", "session.json"), JSON.stringify({ pid: process.pid, port: 9555, ...session }));
  const saved = { ...process.env };
  Object.assign(process.env, { HT_VERIFY_RUN: run }, env);
  try {
    return await connect();
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
}

function worktreeOf(root, repo) {
  const main = path.join(root, "main");
  const gitdir = path.join(main, ".git", "worktrees", "w1");
  mkdirSync(gitdir, { recursive: true });
  writeFileSync(path.join(repo, ".git"), `gitdir: ${gitdir}\n`);
  return main;
}

test("HT_VERIFY_PLAYWRIGHT_PATH wins over every other location", () => {
  const { root, repo, home } = sandbox();
  install(path.join(repo, "node_modules"), "checkout");
  const explicit = install(path.join(root, "explicit", "node_modules"), "explicit");
  const env = { HT_VERIFY_PLAYWRIGHT_PATH: path.join(root, "explicit"), NODE_PATH: path.join(repo, "node_modules") };
  const resolved = resolvePlaywright({ env, repoRoot: repo, home });
  assert.equal(resolved.source, "HT_VERIFY_PLAYWRIGHT_PATH");
  assert.equal(resolved.path, explicit);
  assert.equal(loadPlaywright({ env, repoRoot: repo, home }).marker, "explicit");
});

test("HT_VERIFY_PLAYWRIGHT_PATH accepts the package folder itself", () => {
  const { root, repo, home } = sandbox();
  const explicit = install(path.join(root, "pinned"), "pinned");
  const resolved = resolvePlaywright({ env: { HT_VERIFY_PLAYWRIGHT_PATH: explicit }, repoRoot: repo, home });
  assert.equal(resolved.path, explicit);
});

test("a broken HT_VERIFY_PLAYWRIGHT_PATH fails instead of silently falling back", () => {
  const { root, repo, home } = sandbox();
  install(path.join(repo, "node_modules"), "checkout");
  assert.throws(
    () => resolvePlaywright({ env: { HT_VERIFY_PLAYWRIGHT_PATH: path.join(root, "missing") }, repoRoot: repo, home }),
    (error) => error.code === "not-ready" && error.exit === 2 && /HT_VERIFY_PLAYWRIGHT_PATH/.test(error.message),
  );
});

test("NODE_PATH beats the checkout install", () => {
  const { root, repo, home } = sandbox();
  install(path.join(repo, "node_modules"), "checkout");
  const shared = install(path.join(root, "shared", "node_modules"), "shared");
  const resolved = resolvePlaywright({ env: { NODE_PATH: path.join(root, "shared", "node_modules") }, repoRoot: repo, home });
  assert.equal(resolved.source, "NODE_PATH");
  assert.equal(resolved.path, shared);
});

test("a NODE_PATH entry not named node_modules is a module root, as in Node", () => {
  const { root, repo, home } = sandbox();
  install(path.join(repo, "node_modules"), "checkout");
  install(path.join(root, "qa-modules", "node_modules"), "nested");
  const direct = install(path.join(root, "qa-modules"), "direct");
  const env = { NODE_PATH: path.join(root, "qa-modules") };
  const resolved = resolvePlaywright({ env, repoRoot: repo, home });
  assert.equal(resolved.source, "NODE_PATH");
  assert.equal(resolved.path, direct);
  assert.equal(loadPlaywright({ env, repoRoot: repo, home }).marker, "direct");
});

test("the checkout install beats the main checkout, managed runtime and global installs", () => {
  const { root, repo, home } = sandbox();
  const main = worktreeOf(root, repo);
  install(path.join(main, "node_modules"), "main");
  install(path.join(home, ".local/share/ht-verify/runtime/node_modules"), "runtime");
  install(path.join(home, ".npm-global/lib/node_modules"), "global");
  const checkout = install(path.join(repo, "node_modules"), "checkout");
  const resolved = resolvePlaywright({ env: {}, repoRoot: repo, home });
  assert.equal(resolved.source, "checkout");
  assert.equal(resolved.path, checkout);
});

test("a worktree without an install uses the main checkout", () => {
  const { root, repo, home } = sandbox();
  const main = worktreeOf(root, repo);
  const shared = install(path.join(main, "node_modules"), "main");
  install(path.join(home, ".npm-global/lib/node_modules"), "global");
  const resolved = resolvePlaywright({ env: {}, repoRoot: repo, home });
  assert.equal(resolved.source, "main checkout");
  assert.equal(resolved.path, shared);
});

test("the managed runtime beats global installs", () => {
  const { repo, home } = sandbox();
  install(path.join(home, ".npm-global/lib/node_modules"), "global");
  const runtime = install(path.join(home, ".local/share/ht-verify/runtime/node_modules"), "runtime");
  const resolved = resolvePlaywright({ env: {}, repoRoot: repo, home });
  assert.equal(resolved.source, "managed runtime");
  assert.equal(resolved.path, runtime);
});

test("a worktree with no app install falls back to the npm global prefix", () => {
  const { root, repo, home } = sandbox();
  const prefix = path.join(root, "prefix");
  writeFileSync(path.join(home, ".npmrc"), `prefix=${prefix}\n`);
  const global = install(path.join(prefix, "lib/node_modules"), "global");
  const resolved = resolvePlaywright({ env: {}, repoRoot: repo, home });
  assert.equal(resolved.source, "npm global");
  assert.equal(resolved.path, global);
  assert.equal(loadPlaywright({ env: {}, repoRoot: repo, home }).marker, "global");
});

test("candidates keep the documented search order", () => {
  const { root, repo, home } = sandbox();
  const main = worktreeOf(root, repo);
  const sources = playwrightCandidates({ env: { NODE_PATH: path.join(root, "shared") }, repoRoot: repo, home }).map((candidate) => candidate.source);
  assert.deepEqual(sources.slice(0, 4), ["NODE_PATH", "checkout", "main checkout", "managed runtime"]);
  assert.ok(sources.slice(4).every((source) => source === "npm global"));
  assert.ok(playwrightCandidates({ env: {}, repoRoot: repo, home }).some((candidate) => candidate.dir === path.join(main, "node_modules")));
});

test("no install anywhere gives an actionable error that never asks for an app install", () => {
  const { repo, home } = sandbox();
  assert.throws(
    () => resolvePlaywright({ env: {}, repoRoot: repo, home, systemRoots: [] }),
    (error) => {
      assert.equal(error.code, "not-ready");
      assert.equal(error.exit, 2);
      assert.match(error.next, /npm install --prefix .+ht-verify\/runtime playwright@\^1\.64\.1 && .+ht-verify\/runtime\/node_modules\/\.bin\/playwright install chromium/);
      assert.match(error.next, /HT_VERIFY_PLAYWRIGHT_PATH/);
      assert.doesNotMatch(error.next, /npm ci/);
      assert.ok(error.data.tried.includes(path.join(repo, "node_modules", "playwright")));
      return true;
    },
  );
});

test("a broken HT_VERIFY_PLAYWRIGHT_PATH also names the Chromium install", () => {
  const { root, repo, home } = sandbox();
  assert.throws(
    () => resolvePlaywright({ env: { HT_VERIFY_PLAYWRIGHT_PATH: path.join(root, "missing") }, repoRoot: repo, home }),
    (error) => /playwright install chromium/.test(error.next),
  );
});

test("a session reconnects with the Playwright copy saved when it started", async () => {
  const { root } = sandbox();
  const saved = installBrowser(path.join(root, "saved", "node_modules"), "saved");
  installBrowser(path.join(root, "resolved", "node_modules"), "resolved");
  const { browser, session } = await connectWith({ HT_VERIFY_PLAYWRIGHT_PATH: path.join(root, "resolved") }, { playwright: saved });
  assert.equal(browser.marker, "saved");
  assert.equal(browser.url, "http://127.0.0.1:9555");
  assert.equal(session.playwright, saved);
});

test("a session whose saved Playwright copy is gone falls back to the resolver", async () => {
  const { root } = sandbox();
  installBrowser(path.join(root, "resolved", "node_modules"), "resolved");
  const { browser } = await connectWith({ HT_VERIFY_PLAYWRIGHT_PATH: path.join(root, "resolved") }, { playwright: path.join(root, "removed", "playwright") });
  assert.equal(browser.marker, "resolved");
});
