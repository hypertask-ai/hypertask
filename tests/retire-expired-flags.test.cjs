process.env.FEATURE_FLAG_TYPESCRIPT_PATH = require.resolve("typescript");
const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const gate = import("../.github/scripts/feature-flag-gate.mjs");
const codemod = import("../scripts/retire-expired-flags.mjs");
const now = new Date("2026-11-28T12:00:00Z");
const runtime = (keys) => `import { FEATURE_FLAG_DEFINITIONS } from "@/lib/flags/definitions";
const DEFAULT_FEATURE_FLAG_MODE = "OWNER_AND_QA";
const DEFAULT_BUGFIX_FLAG_MODE = "EVERYONE";
export const FEATURE_FLAG_KEYS = FEATURE_FLAG_DEFINITIONS.map(({ key }) => key);
export const RETIRED_FEATURE_FLAG_KEYS = new Set([\n${keys.map((key) => `  "${key}",\n`).join("")}]);
const RETIRED_CLIENT_FEATURE_FLAGS = {\n${keys.map((key) => `  "${key}": true,\n`).join("")}} as const;
`;

async function fixture(t, count = 3, bad = "") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "retire-flags-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: "1" } }).trim();
  const write = (file, source) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), source); };
  const commit = () => { git("add", "-A"); git("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "fixture"); return git("rev-parse", "HEAD"); };
  git("init", "-q", "--initial-branch=main");
  write(".gitignore", "index.generated.ts\n");
  write("src/lib/flags/keys.ts", 'export * from "./definitions/index.generated";\n');
  write("src/lib/flags/definitions.ts", 'import { FLAG_DEFINITIONS } from "./definitions/index.generated";\nexport const FEATURE_FLAG_DEFINITIONS = FLAG_DEFINITIONS;\n');
  write("src/lib/flags/releaseRisk.ts", 'export const RELEASE_RISK_REQUIRED_FROM = "2026-01-01";\nexport const FEATURE_FLAG_RELEASE_RISKS = {};\n');
  write("src/lib/flags.ts", runtime([]));
  const keys = Array.from({ length: count }, (_, i) => `htpr-${100 + i}-fixture`);
  const modes = { capturedAt: now.toISOString(), modes: {} };
  for (const [i, key] of [...keys, "htpr-1-other"].entries()) {
    const extra = i === 0 && bad === "keep" ? ", keep: true" : i === 0 && bad === "risk" ? ', releaseRisk: { risk: "new", reason: "Fixture", highRisk: "access" }' : "";
    write(`src/lib/flags/definitions/${key}.ts`, `export const FLAG_${i} = "${key}";\nexport default { key: FLAG_${i}, description: "Fixture", shippedOn: "2026-10-01", defaultMode: "OWNER_AND_QA"${extra} } as const;\n`);
    modes.modes[key] = i === count ? "OFF" : i === 0 && ["OFF", "OWNER_ONLY"].includes(bad) ? bad : "EVERYONE";
    if (i < count) write(`e2e/smoke/flag-modes/${key}.json`, '{"mode":"EVERYONE"}\n');
  }
  const ui = `import { useFlag } from "@/hooks/useFlag";\nimport { ${keys.map((_, i) => `FLAG_${i}`).join(", ")} } from "@/lib/flags/keys";\nexport function View() {\n${keys.map((_, i) => `  const enabled${i} = useFlag(FLAG_${i});\n`).join("")}  return [${keys.map((_, i) => `enabled${i} && <span />`).join(", ")}];\n}\n`;
  write("src/components/View.tsx", ui);
  write("src/prisma/migrations/20260101_init/migration.sql", `INSERT INTO "FeatureFlag" ("key") VALUES ('${keys[0]}');\n`);
  write("e2e/smoke/production-flag-modes.json", JSON.stringify(modes));
  const baseSha = commit();
  git("update-ref", "refs/remotes/origin/production", baseSha);
  const remove = async () => {
    for (const key of keys) {
      fs.unlinkSync(path.join(root, `src/lib/flags/definitions/${key}.ts`));
      if (bad !== "missing-mode") fs.unlinkSync(path.join(root, `e2e/smoke/flag-modes/${key}.json`));
      delete modes.modes[key];
    }
    write("src/lib/flags.ts", runtime(keys));
    write("e2e/smoke/production-flag-modes.json", JSON.stringify(modes));
    const { forceFlagOn } = await gate;
    write("src/components/View.tsx", keys.reduce((source, _, i) => forceFlagOn("src/components/View.tsx", source, `FLAG_${i}`), ui) + (bad === "source" ? "export const unrelated = 1;\n" : ""));
    write("src/prisma/migrations/20261128120000_retire/migration.sql", keys.map((key) => `DELETE FROM "FeatureFlag" WHERE "key" = '${key}';\n`).join("") + (bad === "sql" ? 'DROP TABLE "User";\n' : ""));
    write("config/fixture.json", '{"generated":true}\n');
  };
  const evaluate = async () => {
    const headSha = commit(), previous = process.cwd();
    process.chdir(root);
    try { return (await gate).evaluate({ title: "HTPR-9773 [FEATURE] retire flags", baseSha, headSha }); }
    finally { process.chdir(previous); }
  };
  return { root, git, write, keys, remove, evaluate };
}

for (const [count, bad] of [[3, ""], [5, ""], [6, ""], [3, "OFF"], [3, "OWNER_ONLY"], [3, "keep"], [3, "risk"], [3, "source"], [3, "sql"], [3, "missing-mode"]]) {
  test(`exact retirement of ${count} flags: ${bad || "valid"}`, async (t) => {
    const f = await fixture(t, count, bad);
    await f.remove();
    const result = await f.evaluate();
    assert.equal(result.pass, count <= 5 && !bad, result.reason);
    if (result.pass) assert.match(result.reason, /already on for everyone/);
  });
}

test("codemod dry-run is read-only and its deterministic five-flag batch passes the gate", async (t) => {
  const f = await fixture(t, 5);
  const { retireExpiredFlags } = await codemod;
  const args = { root: f.root, now };
  const before = f.git("status", "--porcelain");
  const summary = await retireExpiredFlags({ ...args, argv: ["--dry-run", "--count", "5"] });
  assert.deepEqual(summary, { eligible: 5, selected: f.keys });
  assert.deepEqual(await retireExpiredFlags({ ...args, argv: ["--dry-run", "--count", "5"] }), summary);
  assert.equal(fs.existsSync(path.join(f.root, "src/lib/flags/definitions/index.generated.ts")), false);
  assert.equal(f.git("status", "--porcelain"), before);
  assert.deepEqual(await retireExpiredFlags({ ...args, argv: ["--count", "5"] }), summary);
  const result = await f.evaluate();
  assert.equal(result.pass, true, result.reason);
});

test("automatic selection skips complex test references but explicit keys can select them", async (t) => {
  const f = await fixture(t, 3);
  f.write("tests/complex.cjs", `const key = "${f.keys[0]}";\n`);
  const { retireExpiredFlags } = await codemod;
  assert.equal((await retireExpiredFlags({ root: f.root, now, argv: ["--dry-run"] })).eligible, 2);
  assert.deepEqual((await retireExpiredFlags({ root: f.root, now, argv: ["--dry-run", "--keys", f.keys[0]] })).selected, [f.keys[0]]);
});

for (const bad of ["OFF", "OWNER_ONLY", "risk", "keep"]) {
  test(`codemod excludes ${bad} flags even with explicit keys`, async (t) => {
    const f = await fixture(t, 3, bad);
    const { retireExpiredFlags } = await codemod;
    assert.equal((await retireExpiredFlags({ root: f.root, now, argv: ["--dry-run"] })).eligible, 2);
    await assert.rejects(retireExpiredFlags({ root: f.root, now, argv: ["--dry-run", "--keys", f.keys[0]] }), /not safely eligible/);
  });
}

test("codemod uses an inclusive fourteen-day UTC cutoff and rejects oversized batches", async (t) => {
  const f = await fixture(t, 3);
  const { retireExpiredFlags } = await codemod;
  for (const [date, eligible] of [["2026-10-14", 0], ["2026-10-15", 3]]) {
    assert.equal((await retireExpiredFlags({ root: f.root, now: new Date(`${date}T23:00:00Z`), argv: ["--dry-run"] })).eligible, eligible);
  }
  await assert.rejects(retireExpiredFlags({ root: f.root, now, argv: ["--dry-run", "--count", "6"] }), /1\.\.5/);
});
