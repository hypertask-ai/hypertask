const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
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

const sizeScript = (ceilings, maxLines = 800) =>
  `export const MAX_LINES = ${maxLines};\n\nexport const LEGACY_MAX_LINES = {\n${Object.entries(ceilings).map(([file, limit]) => `  "${file}": ${limit},\n`).join("")}};\n`;

const cleanFiles = () => ({
  "tsconfig.json": JSON.stringify({ compilerOptions }),
  ".oxlintrc.json": JSON.stringify({ overrides: [{ files: ["src/**/*.{ts,tsx}"], rules: { "typescript/ban-ts-comment": banTsComment } }] }),
  "scripts/check-file-size.mjs": sizeScript({}),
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
  assertOnlyRed("zeroLegacyDebt", { "scripts/check-file-size.mjs": sizeScript({ "src/big.ts": 900 }) }, { legacyLargeFiles: 1 }));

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

const importing = (declaration) => `import type { AgentId, UserId } from "@/lib/ids";\n${declaration}\n`;

test("every way of widening a core ID back to its raw type is counted", async () => {
  for (const type of [
    "UserId | number",
    "number | UserId",
    "AgentId | string | null",
    "UserId | null | undefined | number",
    "UserId\n  | number",
    'UserId | User["id"]',
    "UserId[] | number[]",
    "`${UserId}` | string",
  ]) {
    await assertOnlyRed("brandedCoreIds", { "src/lib/wide.ts": importing(`export type Wide = ${type};`) }, { widenedIdUnions: 1, rawIdFiles: 0 });
  }
  await assertOnlyRed("brandedCoreIds", { "src/lib/identity.ts": "export type AnyUserId = UserId | number;\n" }, { widenedIdUnions: 1 });
});

test("branded unions without a raw type are not counted", async () => {
  const report = await evaluate({
    "src/lib/narrow.ts": importing("export type Narrow = { id: UserId | null; owner: UserId | AgentId; title: string | null; total: number };"),
  });
  assert.equal(report.pillars.brandedCoreIds.widenedIdUnions, 0);
  assert.equal(report.passing, true);
});

test("widened ID unions may shrink but never grow, even in a file already counted", async () => {
  const { findRegressions } = await load();
  const widen = (count) => evaluate({ "src/lib/wide.ts": importing(Array.from({ length: count }, (_, index) => `export type Wide${index} = UserId | number;`).join("\n")) });
  const [two, three] = [await widen(2), await widen(3)];
  assert.deepEqual(findRegressions(two, three), [{ counter: "brandedCoreIds.widenedIdUnions", base: 2, head: 3 }]);
  assert.deepEqual(findRegressions(three, two), []);
  assert.deepEqual(findRegressions(three, three), []);
});

test("file-size ceilings may shrink but no single one may rise", async () => {
  const { findRegressions } = await load();
  const ceilings = (limits, maxLines) => evaluate({ "scripts/check-file-size.mjs": sizeScript(limits, maxLines) });
  const base = await ceilings({ "src/a.ts": 1000, "src/b.ts": 1000 });
  assert.deepEqual(findRegressions(base, await ceilings({ "src/a.ts": 1001, "src/b.ts": 1000 })), [
    { counter: "zeroLegacyDebt.sizeCeilings", base: 2800, head: 2801 },
    { counter: "zeroLegacyDebt.sizeCeilings src/a.ts", base: 1000, head: 1001 },
  ]);
  assert.deepEqual(findRegressions(base, await ceilings({ "src/a.ts": 1200, "src/b.ts": 800 })), [
    { counter: "zeroLegacyDebt.sizeCeilings src/a.ts", base: 1000, head: 1200 },
  ]);
  const raisedDefault = findRegressions(base, await ceilings({ "src/a.ts": 1000, "src/b.ts": 1000 }, 900));
  assert.ok(raisedDefault.some(({ counter }) => counter === "zeroLegacyDebt.sizeCeilings MAX_LINES"));
  assert.deepEqual(findRegressions(base, await ceilings({ "src/a.ts": 900 })), []);
});

test("a new oversized file cannot take the slot of a removed one", async () => {
  const { findRegressions } = await load();
  const ceilings = (limits) => evaluate({ "scripts/check-file-size.mjs": sizeScript(limits) });
  const base = await ceilings({ "src/a.ts": 1000, "src/b.ts": 1000 });
  for (const limit of [1000, 900]) {
    assert.deepEqual(findRegressions(base, await ceilings({ "src/a.ts": 1000, "src/new.ts": limit })), [
      { counter: "zeroLegacyDebt.sizeCeilings src/new.ts", base: 0, head: limit },
    ]);
  }
});

test("a ceiling that is not a plain number is refused", () =>
  assert.rejects(evaluate({ "scripts/check-file-size.mjs": sizeScript({ "src/a.ts": "1000 + 500" }) }), /plain numbers/));

test("the CLI fails --no-regression on a widened ID union or a raised ceiling", (t) => {
  const repo = mkdtempSync(path.join(tmpdir(), "rigor-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const write = (files) => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
      writeFileSync(path.join(repo, file), text);
    }
  };
  const git = (...args) => {
    const result = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  };
  const base = {
    ...cleanFiles(),
    "scripts/check-file-size.mjs": sizeScript({ "src/big.ts": 1000 }),
    "src/lib/wide.ts": importing("export type Wide = UserId | number;"),
  };
  write(base);
  git("init", "-q");
  git("add", ".");
  git("commit", "-q", "--no-verify", "-m", "base");
  const gate = () => run("--cwd", repo, "--no-regression", "HEAD");
  assert.equal(gate().status, 0);

  write({ "src/lib/wide.ts": `${base["src/lib/wide.ts"]}export type Wider = AgentId | string;\n` });
  const widened = gate();
  assert.equal(widened.status, 1);
  assert.match(widened.stderr, /regressed brandedCoreIds\.widenedIdUnions: 1 -> 2/);

  write({ ...base, "scripts/check-file-size.mjs": sizeScript({ "src/big.ts": 1001 }) });
  const raised = gate();
  assert.equal(raised.status, 1);
  assert.match(raised.stderr, /regressed zeroLegacyDebt\.sizeCeilings src\/big\.ts: 1000 -> 1001/);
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
