const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const repo = path.resolve(__dirname, "..");
const folder = "src/lib/flags/definitions";

function flagSource(key, identifier) {
  return `export const ${identifier} = "${key}";\nexport default { key: ${identifier}, shippedOn: "2026-10-10", description: "Fixture" } as const;\n`;
}

function writeFlag(root, key, identifier) {
  fs.writeFileSync(path.join(root, folder, `${key}.ts`), flagSource(key, identifier));
}

function checkout(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "htpr-9356-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const file of ["scripts/generate-flag-index.mjs", "scripts/lib/flag-index.cjs", ".github/scripts/feature-flag-registry.mjs"]) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.copyFileSync(path.join(repo, file), path.join(root, file));
  }
  fs.cpSync(path.join(repo, "tests/helpers"), path.join(root, "tests/helpers"), { recursive: true });
  fs.symlinkSync(path.join(repo, "node_modules"), path.join(root, "node_modules"), "dir");
  fs.mkdirSync(path.join(root, folder), { recursive: true });
  writeFlag(root, "htpr-2-second", "SECOND_FLAG");
  writeFlag(root, "htpr-1-first", "FIRST_FLAG");
  fs.writeFileSync(
    path.join(root, "src/lib/flags/uses-index.ts"),
    'import { FLAG_DEFINITIONS } from "./definitions/index.generated";\nexport const keys = FLAG_DEFINITIONS.map((flag) => flag.key);\n',
  );
  return root;
}

function childEnv() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  return env;
}

const ensureScript = 'process.stdout.write(String(require("./scripts/lib/flag-index.cjs").ensureFlagIndex(process.cwd())))';

function ensure(root) {
  const result = spawnSync(process.execPath, ["-e", ensureScript], { cwd: root, encoding: "utf8", env: childEnv() });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout === "true";
}

function index(root) {
  return path.join(root, folder, "index.generated.ts");
}

function leftovers(root) {
  return fs.readdirSync(path.join(root, "src/lib/flags")).filter((name) => name.endsWith(".tmp"));
}

test("a focused test in a checkout without the flag index builds it and passes", (t) => {
  const root = checkout(t);
  fs.writeFileSync(
    path.join(root, "tests/focused.test.cjs"),
    'const test = require("node:test");\nconst assert = require("node:assert/strict");\nconst { loadModule } = require("./helpers/loadModule.cjs");\n' +
      'test("reads the generated flag list", () => {\n  assert.deepEqual(loadModule("src/lib/flags/uses-index.ts").keys, ["htpr-1-first", "htpr-2-second"]);\n});\n',
  );
  assert.equal(fs.existsSync(index(root)), false);

  const result = spawnSync(process.execPath, ["--test", "--test-reporter=tap", "tests/focused.test.cjs"], { cwd: root, encoding: "utf8", env: childEnv() });

  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /# pass 1/);
  assert.match(fs.readFileSync(index(root), "utf8"), /export \{ FIRST_FLAG \} from "\.\/htpr-1-first"/);
});

test("an up-to-date flag index is left alone and a changed flag list rebuilds it", (t) => {
  const root = checkout(t);
  assert.equal(ensure(root), true);
  const before = fs.statSync(index(root));

  assert.equal(ensure(root), false);
  const after = fs.statSync(index(root));
  assert.equal(after.ino, before.ino);
  assert.equal(after.mtimeMs, before.mtimeMs);

  writeFlag(root, "htpr-3-third", "THIRD_FLAG");
  assert.equal(ensure(root), true);
  assert.notEqual(fs.statSync(index(root)).ino, before.ino);
  assert.match(fs.readFileSync(index(root), "utf8"), /export \{ THIRD_FLAG \} from "\.\/htpr-3-third"/);

  fs.rmSync(path.join(root, folder, "htpr-3-third.ts"));
  assert.equal(ensure(root), true);
  assert.doesNotMatch(fs.readFileSync(index(root), "utf8"), /THIRD_FLAG/);
});

test("missing or changed client keys rebuild alongside an up-to-date flag index", (t) => {
  const root = checkout(t);
  const keys = path.join(root, "src/lib/flags/keys.generated.ts");
  assert.equal(ensure(root), true);
  const expected = fs.readFileSync(keys, "utf8");
  for (const corrupt of [() => fs.unlinkSync(keys), () => fs.writeFileSync(keys, "")]) {
    corrupt();
    assert.equal(ensure(root), true);
    assert.equal(fs.readFileSync(keys, "utf8"), expected);
    assert.equal(ensure(root), false);
  }
});

test("an up-to-date flag index in a read-only checkout is read without writing anything", (t) => {
  const readOnly = [];
  t.after(() => { for (const directory of readOnly) fs.chmodSync(directory, 0o755); });
  const root = checkout(t);
  assert.equal(ensure(root), true);
  const before = fs.readFileSync(index(root), "utf8");
  readOnly.push(path.join(root, "src/lib/flags"), path.join(root, folder));
  for (const directory of readOnly) fs.chmodSync(directory, 0o555);

  const generated = spawnSync(process.execPath, ["scripts/generate-flag-index.mjs"], { cwd: root, encoding: "utf8", env: childEnv() });

  assert.equal(generated.status, 0, generated.stderr);
  assert.equal(fs.readFileSync(index(root), "utf8"), before);
  assert.deepEqual(leftovers(root), []);
});

async function parallelEnsure(root) {
  const runs = await Promise.all(Array.from({ length: 8 }, () => new Promise((resolve) => {
    const child = spawn(process.execPath, ["-e", ensureScript], { cwd: root, env: childEnv() });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", (status) => resolve({ status, stderr }));
  })));
  for (const run of runs) assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(leftovers(root), []);
  return fs.readFileSync(index(root), "utf8");
}

test("parallel workers write one complete flag index by renaming a finished file into place", async (t) => {
  const root = checkout(t);
  const written = await parallelEnsure(root);
  const generated = spawnSync(process.execPath, ["scripts/generate-flag-index.mjs"], { cwd: root, encoding: "utf8", env: childEnv() });
  assert.equal(generated.status, 0, generated.stderr);
  assert.equal(fs.readFileSync(index(root), "utf8"), written);
  assert.match(written, /^export const FLAG_DEFINITIONS = \[\n {2}flag0,\n {2}flag1,\n\] as const;\n$/m);

  const before = fs.statSync(index(root)).ino;
  writeFlag(root, "htpr-3-third", "THIRD_FLAG");
  const rebuilt = await parallelEnsure(root);
  assert.notEqual(fs.statSync(index(root)).ino, before);
  assert.match(rebuilt, /^export const FLAG_DEFINITIONS = \[\n {2}flag0,\n {2}flag1,\n {2}flag2,\n\] as const;\n$/m);
});
