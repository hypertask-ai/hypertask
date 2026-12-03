process.env.FEATURE_FLAG_TYPESCRIPT_PATH = require.resolve("typescript");
const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");

const root = path.resolve(__dirname, "..");
const scriptUrl = pathToFileURL(path.join(root, ".github/scripts/feature-flag-gate.mjs")).href;
const CEILING = ".github/scripts/feature-flag-ceiling.json";

function writeFile(dir, relative, content) {
  const full = path.join(dir, relative);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

function definition(key) {
  const name = key.toUpperCase().replace(/-/g, "_");
  return `export const ${name} = "${key}";\nexport default { key: ${name}, defaultMode: "EVERYONE", description: "fixture" } as const;\n`;
}

function makeRepo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flag-ceiling-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (args) => execFileSync("git", args, {
    cwd: dir, encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: os.devNull },
  });
  git(["init", "-q", "--initial-branch=main"]);
  git(["config", "user.email", "test@example.com"]);
  git(["config", "user.name", "Test"]);
  writeFile(dir, "src/lib/flags/keys.ts", 'export const OTHER_FLAG = "htpr-1-other";\n');
  writeFile(dir, "src/lib/flags.ts", 'import { OTHER_FLAG } from "@/lib/flags/keys";\nconst FEATURE_FLAG_DEFINITIONS = [\n  { key: OTHER_FLAG, description: "fixture" },\n];\nconst DEFAULT_FEATURE_FLAG_MODE = "OWNER_AND_QA";\n');
  return { dir, git };
}

function commit(git, message) {
  git(["add", "-A"]);
  git(["commit", "-q", "-m", message]);
  return git(["rev-parse", "HEAD"]).trim();
}

async function evaluate(title, baseSha, headSha, cwd, labels = []) {
  const original = process.cwd();
  process.chdir(cwd);
  try {
    const { evaluate: run } = await import(scriptUrl);
    return await run({ title, baseSha, headSha, labels });
  } finally {
    process.chdir(original);
  }
}

function inRepo(cwd, run) {
  const original = process.cwd();
  process.chdir(cwd);
  try {
    return run();
  } finally {
    process.chdir(original);
  }
}

async function loadCeiling() {
  const { validateFlagCeiling } = await import(scriptUrl);
  return validateFlagCeiling;
}

test("a flag above the ceiling fails with the retire count", async (t) => {
  const { dir, git } = makeRepo(t);
  const base = commit(git, "base");
  writeFile(dir, CEILING, '{"maxFlags": 0}\n');
  writeFile(dir, "src/lib/flags/definitions/htpr-9983-new-flag.ts", definition("htpr-9983-new-flag"));
  const head = commit(git, "one flag, no room");
  const result = await evaluate("HTPR-9983 [FEATURE] add flag", base, head, dir);
  assert.equal(result.pass, false, result.reason);
  assert.match(result.reason, /src\/lib\/flags\/definitions\/ holds 1 definitions, above the ceiling of 0/);
  assert.match(result.reason, /retire 1 expired flag first/);
});

test("the ceiling cannot increase", async (t) => {
  const { dir, git } = makeRepo(t);
  const validateFlagCeiling = await loadCeiling();
  writeFile(dir, CEILING, '{"maxFlags": 3}\n');
  const base = commit(git, "base ceiling");
  writeFile(dir, CEILING, '{"maxFlags": 4}\n');
  const head = commit(git, "raise ceiling");
  assert.throws(
    () => inRepo(dir, () => validateFlagCeiling({ baseSha: base, headSha: head, changedFiles: [CEILING] })),
    /feature-flag ceiling cannot increase \(3 -> 4\)/,
  );
});

test("the ceiling file cannot be deleted or malformed once committed", async (t) => {
  const { dir, git } = makeRepo(t);
  const validateFlagCeiling = await loadCeiling();
  writeFile(dir, CEILING, '{"maxFlags": 3}\n');
  const base = commit(git, "base ceiling");
  writeFile(dir, CEILING, '{"maxFlags": -1}\n');
  const malformed = commit(git, "bad ceiling");
  assert.throws(
    () => inRepo(dir, () => validateFlagCeiling({ baseSha: base, headSha: malformed, changedFiles: [CEILING] })),
    /non-negative integer maxFlags/,
  );
  fs.rmSync(path.join(dir, CEILING));
  const deleted = commit(git, "delete ceiling");
  assert.throws(
    () => inRepo(dir, () => validateFlagCeiling({ baseSha: base, headSha: deleted, changedFiles: [CEILING] })),
    /cannot be deleted/,
  );
});

test("retiring flags below the ceiling and lowering it both pass", async (t) => {
  const { dir, git } = makeRepo(t);
  const validateFlagCeiling = await loadCeiling();
  writeFile(dir, CEILING, '{"maxFlags": 3}\n');
  writeFile(dir, "src/lib/flags/definitions/htpr-1-first.ts", definition("htpr-1-first"));
  writeFile(dir, "src/lib/flags/definitions/htpr-1-second.ts", definition("htpr-1-second"));
  const base = commit(git, "two flags under the ceiling");
  fs.rmSync(path.join(dir, "src/lib/flags/definitions/htpr-1-second.ts"));
  const retired = commit(git, "retire one flag");
  assert.doesNotThrow(() => inRepo(dir, () => validateFlagCeiling({
    baseSha: base, headSha: retired, changedFiles: ["src/lib/flags/definitions/htpr-1-second.ts"],
  })));
  writeFile(dir, CEILING, '{"maxFlags": 1}\n');
  const lowered = commit(git, "lower the ceiling");
  assert.doesNotThrow(() => inRepo(dir, () => validateFlagCeiling({ baseSha: retired, headSha: lowered, changedFiles: [CEILING] })));
});

test("POLISH and CLEANUP exempt small reversible UI changes", async (t) => {
  for (const tag of ["POLISH", "CLEANUP"]) {
    const { dir, git } = makeRepo(t);
    writeFile(dir, "src/components/Widget.tsx", "export const Widget = () => null;\n");
    const base = commit(git, "base");
    writeFile(dir, "src/components/Widget.tsx", "export const Widget = () => <div className=\"gap-2\" />;\n");
    const head = commit(git, "small polish");
    const result = await evaluate(`HTPR-9983 [${tag}] tidy widget spacing`, base, head, dir);
    assert.equal(result.pass, true, result.reason);
    assert.equal(result.ownerReview, "exempt-ui");
  }
});

test("POLISH and CLEANUP cannot drop a condition that widens UI exposure", async (t) => {
  const { dir, git } = makeRepo(t);
  writeFile(dir, "src/components/Global/Banner.tsx", "export const Banner = () => <div>Consent</div>;\n");
  writeFile(dir, "src/components/Providers.tsx", 'import { Banner } from "./Global/Banner";\nexport const Providers = () => <>{!currentUser && <Banner />}</>;\n');
  const base = commit(git, "guest banner");
  writeFile(dir, "src/components/Providers.tsx", 'import { Banner } from "./Global/Banner";\nexport const Providers = () => <Banner />;\n');
  const head = commit(git, "banner for everyone");
  for (const tag of ["POLISH", "CLEANUP"]) {
    const result = await evaluate(`HTPR-9983 [${tag}] consent`, base, head, dir);
    assert.equal(result.pass, false, result.reason);
    assert.match(result.reason, /Providers.tsx:Banner condition removed\) without a flag/);
  }
});

test("guarded tags cannot bypass layout hydration files", async (t) => {
  for (const tag of ["SPEED", "COST", "POLISH", "CLEANUP"]) {
    for (const [file, before, after] of [
      ["src/lib/firstScreen/boardDisplay.ts", "export const columns = () => [];\n", 'export const columns = () => ["saved"];\n'],
      ["src/utils/Providers.tsx", "export const Providers = () => null;\n", "export const Providers = () => <div />;\n"],
    ]) {
      const { dir, git } = makeRepo(t);
      writeFile(dir, file, before);
      const base = commit(git, "base");
      writeFile(dir, file, after);
      const head = commit(git, "layout snapshot");
      const result = await evaluate(`HTPR-9983 [${tag}] hydrate saved sidebar`, base, head, dir);
      assert.equal(result.pass, false, `${tag} ${file}: ${result.reason}`);
      assert.match(result.reason, /OWNER_AND_QA feature flag even on \[SPEED\] pull requests/);
    }
  }
});

test("guarded tags cannot bypass money, access, deletion or customer email code", async (t) => {
  for (const tag of ["SPEED", "COST", "POLISH", "CLEANUP"]) {
    for (const file of [
      "src/app/api/stripe/checkout/route.ts",
      "src/app/api/auth/force-signout/route.ts",
      "src/app/api/users/delete-account/route.ts",
      "src/app/api/integrations/email/send/route.ts",
    ]) {
      const { dir, git } = makeRepo(t);
      writeFile(dir, file, 'export function POST() { return "old"; }\n');
      const base = commit(git, "base");
      writeFile(dir, file, 'export function POST() { return "new"; }\n');
      const head = commit(git, "changed risk path");
      const result = await evaluate(`HTPR-9983 [${tag}] tidy handler`, base, head, dir);
      assert.equal(result.pass, false, `${tag} ${file}: ${result.reason}`);
      assert.match(result.reason, /cannot exempt it/);
    }
  }
});

test("POLISH and CLEANUP stay inside the 150-line UI budget", async (t) => {
  for (const tag of ["POLISH", "CLEANUP"]) {
    const { dir, git } = makeRepo(t);
    const base = commit(git, "base");
    writeFile(dir, "src/components/Widget.tsx", Array.from({ length: 151 }, (_, i) => `const line${i} = ${i};`).join("\n"));
    const head = commit(git, "large polish");
    const result = await evaluate(`HTPR-9983 [${tag}] polish widget`, base, head, dir);
    assert.equal(result.pass, false, result.reason);
    assert.match(result.reason, /over the 150-line budget/);
  }
});
