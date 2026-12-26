const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.join(__dirname, "..");
const script = path.join(root, "scripts/check-rigor.mjs");
const load = () => import("../scripts/check-rigor.mjs");
const run = (...args) => spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8" });

const FLAGS = ["strict", "noFallthroughCasesInSwitch", "forceConsistentCasingInFileNames", "noImplicitOverride", "noImplicitReturns", "noUncheckedIndexedAccess", "exactOptionalPropertyTypes"];
const IDS = ["UserId", "AgentId", "TeamId", "ProjectId", "TaskId", "SectionId", "CommentId"];
const banTsComment = ["error", { "ts-ignore": true, "ts-expect-error": true, "ts-nocheck": true }];
const compilerOptions = Object.fromEntries(FLAGS.map((flag) => [flag, true]));
const idTypes = IDS.map((id) => `export type ${id} = string & { readonly __brand: "${id}" };`);

const cleanFiles = () => ({
  "tsconfig.json": JSON.stringify({ compilerOptions }),
  ".oxlintrc.json": JSON.stringify({ overrides: [{ files: ["src/**/*.{ts,tsx}"], rules: { "typescript/ban-ts-comment": banTsComment } }] }),
  "scripts/check-file-size.mjs": "export const LEGACY_MAX_LINES = {};\n",
  "eslint-local-rules/legacy-stack-baseline.json": JSON.stringify({ pagesApi: [], axios: [], nookies: [], taintedConsole: {} }),
  "eslint-local-rules/caller-refusals-baseline.json": "{}",
  "src/lib/ids.ts": [...idTypes, "export type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };"].join("\n"),
  "src/app/api/tasks/route.ts": 'import type { TaskId } from "@/lib/ids";\nexport const POST = async (req: Request) => bodySchema.parse(await req.json());\n',
});

async function evaluate(change = {}) {
  const { evaluateRigor } = await load();
  const files = Object.fromEntries(Object.entries({ ...cleanFiles(), ...change }).filter(([, text]) => text !== undefined));
  return evaluateRigor({ ref: "synthetic", files });
}

async function assertOnlyRed(name, change, expected) {
  const report = await evaluate(change);
  const red = Object.keys(report.pillars).filter((key) => !report.pillars[key].passing);
  assert.deepEqual(red, [name]);
  assert.equal(report.passing, false);
  assert.ok(report.overallPct < 100);
  for (const [key, value] of Object.entries(expected)) assert.deepEqual(report.pillars[name][key], value, key);
}

test("a clean snapshot scores 100 on every pillar", async () => {
  const report = await evaluate();
  assert.equal(report.passing, true);
  assert.equal(report.overallPct, 100);
});

test("a disabled compiler flag turns compilerStrictness red", () =>
  assertOnlyRed(
    "compilerStrictness",
    { "tsconfig.json": JSON.stringify({ compilerOptions: { ...compilerOptions, noUncheckedIndexedAccess: false } }) },
    { missingFlags: ["noUncheckedIndexedAccess"] },
  ));

test("a strict-family override turns compilerStrictness red and regresses", async () => {
  const change = { "tsconfig.json": JSON.stringify({ compilerOptions: { ...compilerOptions, strict: true, noImplicitAny: false } }) };
  await assertOnlyRed("compilerStrictness", change, { missingFlags: [], disabledStrictOptions: ["noImplicitAny"] });
  const { findRegressions } = await load();
  const [regression] = findRegressions(await evaluate(), await evaluate(change));
  assert.deepEqual(regression, { counter: "compilerStrictness.disabledStrictOptions", base: 0, head: 1 });
});

test("a route parsing only with JSON.parse turns apiBoundarySchemas red", () =>
  assertOnlyRed(
    "apiBoundarySchemas",
    { "src/app/api/raw/route.ts": "export const POST = async (req: Request) => JSON.parse((await req.json()).data);\n" },
    { unparsedAppJson: 1, parsed: 1 },
  ));

test("removing src/lib/ids.ts turns brandedCoreIds red", () =>
  assertOnlyRed("brandedCoreIds", { "src/lib/ids.ts": undefined }, { idsModulePresent: false, defined: 0 }));

test("the real unique symbol brands pass and any unbranded alias turns only brandedCoreIds red", async () => {
  const realIds = {
    "src/lib/ids.ts": readFileSync(path.join(root, "src/lib/ids.ts"), "utf8"),
    "src/lib/identity.ts": readFileSync(path.join(root, "src/lib/identity.ts"), "utf8"),
  };
  const report = await evaluate(realIds);
  assert.equal(report.passing, true);
  assert.equal(report.pillars.brandedCoreIds.defined, 8);
  assert.deepEqual(report.pillars.brandedCoreIds.missing, []);

  for (const id of IDS) {
    const declaration = new RegExp(`export type ${id} = [^;]+;`);
    for (const planted of [
      `export type ${id} = string;`,
      `export type ${id} = string`,
      `export type ${id} = string & { readonly [undeclaredBrand]: true };`,
      `export type ${id} = string & { readonly [taskIdBrand]?: true };`,
    ]) {
      const ids = realIds["src/lib/ids.ts"].replace(declaration, planted);
      assert.notEqual(ids, realIds["src/lib/ids.ts"]);
      await assertOnlyRed("brandedCoreIds", { ...realIds, "src/lib/ids.ts": ids }, { defined: 7, missing: [id] });
    }
  }
});

test("a silent catch handler turns zeroSilentCatches red", () =>
  assertOnlyRed("zeroSilentCatches", { "src/lib/quiet.ts": "export const quiet = () => load().catch(() => null);\n" }, { silentCatchFiles: 1 }));

test("an as any cast turns zeroEscapeHatches red", () =>
  assertOnlyRed("zeroEscapeHatches", { "src/lib/cast.ts": "export const cast = (value: unknown) => value as any;\n" }, { asAny: 1, tsSuppressions: 0 }));

test("a frozen oversized file turns zeroLegacyDebt red", () =>
  assertOnlyRed("zeroLegacyDebt", { "scripts/check-file-size.mjs": 'export const LEGACY_MAX_LINES = {\n  "src/big.ts": 900,\n};\n' }, { legacyLargeFiles: 1 }));

test("one defect among thousands of files never rounds up to 100", async () => {
  const many = Object.fromEntries(Array.from({ length: 5000 }, (_, index) => [`src/lib/ok${index}.ts`, "export {};\n"]));
  const report = await evaluate({ ...many, "src/lib/quiet.ts": "try { load(); } catch (error) {\n}\n" });
  assert.equal(report.pillars.zeroSilentCatches.pct, 99.9);
  assert.equal(report.overallPct, 99.9);
});

test("findRegressions names the counter that got worse and ignores improvements", async () => {
  const { findRegressions } = await load();
  const clean = await evaluate();
  const worse = await evaluate({ "src/lib/cast.ts": "export const cast = (value: unknown) => value as any;\n" });
  assert.deepEqual(findRegressions(clean, worse).map(({ counter }) => counter), ["zeroEscapeHatches.asAny", "overallPct"]);
  assert.deepEqual(findRegressions(worse, clean), []);
});

test("raising an existing file's numeric allowance is a regression", async () => {
  const { findRegressions } = await load();
  const allow = (count) => evaluate({
    "eslint-local-rules/legacy-stack-baseline.json": JSON.stringify({ pagesApi: [], axios: [], nookies: [], taintedConsole: { "a.ts": count } }),
    "eslint-local-rules/caller-refusals-baseline.json": JSON.stringify({ "a.ts": count }),
  });
  assert.deepEqual(findRegressions(await allow(1), await allow(6)), ["callerRefusals", "taintedConsole"].map((key) => ({ counter: `zeroLegacyDebt.${key}`, base: 1, head: 6 })));
});

test("the CLI reports all six pillars of the real repo and --strict follows passing", () => {
  const json = run("--json");
  assert.equal(json.status, 0, json.stderr);
  const report = JSON.parse(json.stdout);
  assert.deepEqual(Object.keys(report.pillars), ["compilerStrictness", "apiBoundarySchemas", "brandedCoreIds", "zeroSilentCatches", "zeroEscapeHatches", "zeroLegacyDebt"]);
  assert.equal(report.passing, false);
  assert.equal(run("--strict").status, 1);
  assert.equal(run("--no-regression", "HEAD").status, 0);
  assert.equal(run("--unknown").status, 2);
});
