process.env.FEATURE_FLAG_TYPESCRIPT_PATH ||= require.resolve("typescript");
const assert = require("node:assert/strict"), test = require("node:test");
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const { execFileSync } = require("node:child_process");
const typescript = require(process.env.FEATURE_FLAG_TYPESCRIPT_PATH);
const codemod = import("../scripts/bulk-retire-flags.mjs");
const fold = async (file, source, symbol, key) => (await codemod).foldFlagOnExtended(file, source, symbol, typescript, key);

const CLIENT = [
  'import { useEffect } from "react";',
  'import { useFlag, useFlagReady } from "@/hooks/useFlag";',
  'import { HTPR_9001_FOO_FLAG } from "@/lib/flags/definitions/htpr-9001-foo";',
  'export function Panel({ userId }: { userId: number }) {',
  '  const fooEnabled = useFlag(HTPR_9001_FOO_FLAG);',
  '  const ready = useFlagReady(HTPR_9001_FOO_FLAG);',
  '  useEffect(() => { track(userId); }, [fooEnabled, ready, userId]);',
  '  if (!ready) return;',
  '  log(fooEnabled);',
  '  return <Card enabled={fooEnabled} options={{ fooEnabled }} />;',
  '}',
].join("\n") + "\n";
const SERVER = 'import { isFeatureEnabled } from "@/lib/flags";\nimport { HTPR_9002_BAR_FLAG } from "@/lib/flags/definitions/htpr-9002-bar";\nexport async function load(userId: number) {\n  const enabled = await isFeatureEnabled(HTPR_9002_BAR_FLAG, userId).catch(() => false);\n  if (!enabled) return;\n  return run(userId);\n}\n';
const MULTI = 'import { isFeatureEnabled } from "@/lib/flags";\nimport { HTPR_9003_ONE_FLAG } from "@/lib/flags/definitions/htpr-9003-one";\nimport { HTPR_9004_TWO_FLAG } from "@/lib/flags/definitions/htpr-9004-two";\nexport async function pick(userId: number) {\n  const one = await isFeatureEnabled(HTPR_9003_ONE_FLAG, userId);\n  const two = await isFeatureEnabled(HTPR_9004_TWO_FLAG, userId);\n  return one ? alpha() : two ? beta() : gamma();\n}\n';

test("folds client hooks, hook deps, shorthand props and the dead early return", async () => {
  const folded = await fold("src/components/Panel.tsx", CLIENT, "HTPR_9001_FOO_FLAG");
  for (const gone of ["HTPR_9001_FOO_FLAG", "useFlag", "if (!ready) return;", "const fooEnabled", "const ready"]) assert.ok(!folded.includes(gone), gone);
  for (const kept of ['import { useEffect } from "react";', "[userId]", "log(true);", "enabled={true}", "options={{ fooEnabled: true }}"]) assert.ok(folded.includes(kept), kept);
  assert.ok((await fold("src/components/Panel.tsx", CLIENT.replace("[fooEnabled, ready, userId]", "[userId, fooEnabled, ready]"), "HTPR_9001_FOO_FLAG")).includes("}, [userId]);"));
});

test("folds awaited reads, two flags in one file, drops unused imports and is idempotent", async () => {
  const server = await fold("src/lib/load.ts", SERVER, "HTPR_9002_BAR_FLAG");
  for (const gone of ["HTPR_9002_BAR_FLAG", "isFeatureEnabled", "enabled"]) assert.ok(!server.includes(gone), gone);
  assert.ok(server.includes("return run(userId);"));
  let multi = await fold("src/lib/pick.ts", MULTI, "HTPR_9003_ONE_FLAG");
  multi = (await codemod).foldFlagOnExtended("src/lib/pick.ts", multi, "HTPR_9004_TWO_FLAG", typescript);
  for (const gone of ["HTPR_9003_ONE_FLAG", "HTPR_9004_TWO_FLAG", "isFeatureEnabled"]) assert.ok(!multi.includes(gone), gone);
  assert.ok(multi.includes("return alpha();"));
  assert.equal(await fold("src/lib/pick.ts", multi, "HTPR_9003_ONE_FLAG"), multi);
});

test("retires every selected flag in a fixture repo and leaves a dry run untouched", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bulk-retire-flags-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (file, source) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), source); };
  const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
  const definition = (name, key) => `import type { FeatureFlagDefinition } from "../definitions";\nexport const ${name} = "${key}";\nexport default { key: ${name}, shippedOn: "2026-10-01", description: "Fixture.", kind: "feature" } as const satisfies FeatureFlagDefinition;\n`;
  const keys = ["htpr-8001-demo", "htpr-8002-demo"];
  write("src/lib/flags/definitions/htpr-8001-demo.ts", definition("HTPR_8001_DEMO_FLAG", keys[0]));
  write("src/lib/flags/definitions/htpr-8002-demo.ts", definition("HTPR_8002_DEMO_FLAG", keys[1]));
  write("src/lib/flags/definitions/htpr-8003-live.ts", definition("HTPR_8003_LIVE_FLAG", "htpr-8003-live"));
  write("src/lib/flags.ts", 'export const RETIRED_FEATURE_FLAG_KEYS = new Set([\n  "htpr-7000-old",\n]);\n');
  write("src/lib/consumer.ts", SERVER.replace("HTPR_9002_BAR_FLAG", "HTPR_8001_DEMO_FLAG").replace("htpr-9002-bar", "htpr-8001-demo"));
  write("src/components/Panel.tsx", CLIENT.replaceAll("HTPR_9001_FOO_FLAG", "HTPR_8002_DEMO_FLAG").replace("htpr-9001-foo", "htpr-8002-demo"));
  write("e2e/smoke/production-flag-modes.json", JSON.stringify({ modes: { "htpr-8001-demo": "EVERYONE", "htpr-8002-demo": "EVERYONE", "htpr-8003-live": "OWNER_AND_QA" } }));
  write("e2e/smoke/flag-modes/htpr-8001-demo.json", '{"mode":"EVERYONE"}');
  write("tests/htpr-8001-demo-flag.test.cjs", 'const key = "htpr-8001-demo";\n');
  write("tests/consumer.test.cjs", "module.exports = 1;\n");
  write("flags.json", JSON.stringify(keys.map((key) => ({ key, mode: "EVERYONE", keep: false, kind: "feature", releasedAt: "2026-10-01T00:00:00Z" }))));
  execFileSync("git", ["init", "-q", "--initial-branch=main"], { cwd: root });
  const argv = ["--flag-states", "flags.json", "--count", "5"], consumerBefore = read("src/lib/consumer.ts");
  const dryRun = await (await codemod).bulkRetireFlags({ root, argv: [...argv, "--dry-run"] });
  assert.deepEqual([dryRun.totalDue, dryRun.foldableCount, dryRun.selected, dryRun.flagOnlyTestFiles], [2, 2, keys, ["tests/htpr-8001-demo-flag.test.cjs"]]);
  assert.equal(read("src/lib/consumer.ts"), consumerBefore);
  assert.ok(fs.existsSync(path.join(root, "src/lib/flags/definitions/htpr-8001-demo.ts")));
  const summary = await (await codemod).bulkRetireFlags({ root, argv: [...argv, "--migration-name", "e2e_demo_flags"] });
  assert.deepEqual(summary.selected, keys);
  assert.ok(!fs.existsSync(path.join(root, "src/lib/flags/definitions/htpr-8001-demo.ts")) && !fs.existsSync(path.join(root, "src/lib/flags/definitions/htpr-8002-demo.ts")));
  assert.ok(fs.existsSync(path.join(root, "src/lib/flags/definitions/htpr-8003-live.ts")) && !fs.existsSync(path.join(root, "e2e/smoke/flag-modes/htpr-8001-demo.json")));
  assert.deepEqual(Object.keys(JSON.parse(read("e2e/smoke/production-flag-modes.json")).modes), ["htpr-8003-live"]);
  assert.ok(read("src/lib/flags.ts").includes('  "htpr-8001-demo",\n  "htpr-8002-demo",\n  "htpr-7000-old",'));
  assert.ok(!read("src/lib/consumer.ts").includes("HTPR_8001_DEMO_FLAG") && !read("src/components/Panel.tsx").includes("HTPR_8002_DEMO_FLAG"));
  const migrations = fs.readdirSync(path.join(root, "src/prisma/migrations"));
  assert.equal(migrations.length, 1);
  assert.ok(migrations[0].endsWith("_e2e_demo_flags"));
  assert.equal(read(`src/prisma/migrations/${migrations[0]}/migration.sql`), `${keys.map((key) => `DELETE FROM "FeatureFlag" WHERE "key" = '${key}';`).join("\n")}\n`);
});

test("--include-existing-removal-tasks retires an expired flag that already carries a removal task", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bulk-retire-flags-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (file, source) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), source); };
  write("src/lib/flags/definitions/htpr-8004-demo.ts", 'export const HTPR_8004_DEMO_FLAG = "htpr-8004-demo";\nexport default { key: HTPR_8004_DEMO_FLAG, shippedOn: "2020-01-01", description: "Fixture.", kind: "feature" } as const;\n');
  write("src/lib/consumer.ts", SERVER.replace("HTPR_9002_BAR_FLAG", "HTPR_8004_DEMO_FLAG").replace("htpr-9002-bar", "htpr-8004-demo"));
  write("flags.json", JSON.stringify([{ key: "htpr-8004-demo", mode: "EVERYONE", keep: false, kind: "feature", releasedAt: "2020-01-01T00:00:00Z", removalTaskId: 4321 }]));
  const argv = ["--flag-states", "flags.json", "--count", "5", "--dry-run"];
  const skipped = await (await codemod).bulkRetireFlags({ root, argv });
  assert.deepEqual([skipped.totalDue, skipped.selected], [0, []]);
  const included = await (await codemod).bulkRetireFlags({ root, argv: [...argv, "--include-existing-removal-tasks"] });
  assert.deepEqual([included.totalDue, included.foldableCount, included.selected], [1, 1, ["htpr-8004-demo"]]);
});

const DYNAMIC = 'export async function realError(userId: number) {\n  const { HTPR_9005_DYN_FLAG, isFeatureEnabled } = await import("@/lib/flags");\n  return isFeatureEnabled(HTPR_9005_DYN_FLAG, userId);\n}\nexport async function skip(userId: number) {\n  const { HTPR_9005_DYN_FLAG, HTPR_9006_KEEP_FLAG, isFeatureEnabled } = await import("@/lib/flags");\n  if (await isFeatureEnabled(HTPR_9005_DYN_FLAG, userId)) start();\n  return isFeatureEnabled(HTPR_9006_KEEP_FLAG, userId);\n}\nexport async function hello(userId: number) {\n  const [{ isFeatureEnabled }, { HTPR_9005_DYN_FLAG }, { HTPR_9006_KEEP_FLAG }] = await Promise.all([\n    import("@/lib/flags"),\n    import("@/lib/flags/definitions/htpr-9005-dyn"),\n    import("@/lib/flags/definitions/htpr-9006-keep"),\n  ]);\n  return { dyn: await isFeatureEnabled(HTPR_9005_DYN_FLAG, userId), keep: await isFeatureEnabled(HTPR_9006_KEEP_FLAG, userId) };\n}\nexport async function quiet(userId: number) {\n  try {\n    const [{ isFeatureEnabled }, { HTPR_9005_DYN_FLAG }] = await Promise.all([import("@/lib/flags"), import("@/lib/flags/definitions/htpr-9005-dyn")]);\n    return await isFeatureEnabled(HTPR_9005_DYN_FLAG, userId);\n  } catch {\n    return false;\n  }\n}\nexport async function upstash(userId: number) {\n  const { HTPR_9005_DYN_FLAG } = await import("@/lib/flags/keys");\n  const { isFeatureEnabled } = await import("@/lib/flags");\n  return withSnapshot(() => isFeatureEnabled(HTPR_9005_DYN_FLAG, userId).catch(() => false));\n}\n';
const SYNC = 'import { isFeatureEnabled } from "@/lib/flags";\nimport { HTPR_9007_SYNC_FLAG } from "@/lib/flags/definitions/htpr-9007-sync";\nexport function standalone(userId: number): Promise<boolean> {\n  return isFeatureEnabled(HTPR_9007_SYNC_FLAG, userId);\n}\nexport const reads = (userId: number) => Promise.all([load(userId), isFeatureEnabled(HTPR_9007_SYNC_FLAG, userId)]);\nexport async function archive(userId: number) {\n  if (await (await import("@/lib/flags")).isFeatureEnabled(HTPR_9007_SYNC_FLAG, userId)) await archiveAll();\n  return null;\n}\nexport async function caching(userId: number) {\n  return import("@/lib/flags").then(({ isFeatureEnabled }) => isFeatureEnabled(HTPR_9007_SYNC_FLAG, userId)).catch(() => false);\n}\n';
const CANDIDATES = 'import { featureFlagCandidateUserIds, isFeatureEnabled } from "@/lib/flags";\nimport { HTPR_9008_CANDIDATES_FLAG } from "@/lib/flags/definitions/htpr-9008-candidates";\nexport async function exact() {\n  let enabled = false;\n  try {\n    enabled = await featureFlagCandidateUserIds(HTPR_9008_CANDIDATES_FLAG) === null;\n  } catch {}\n  return enabled;\n}\nexport async function partial() {\n  return await featureFlagCandidateUserIds(HTPR_9008_CANDIDATES_FLAG) !== null;\n}\nexport async function plain(userId?: number) {\n  return userId === undefined\n    ? await featureFlagCandidateUserIds(HTPR_9008_CANDIDATES_FLAG) === null\n    : await isFeatureEnabled(HTPR_9008_CANDIDATES_FLAG, userId);\n}\n';
const NAMED = 'import { useFlag } from "@/hooks/useFlag";\nimport { isFeatureEnabled } from "@/lib/flags";\nconst HTPR_9009_NAMED_FLAG = "htpr-9009-named";\nexport function Menu() {\n  const keepClosed = useFlag("htpr-9009-named");\n  return keepClosed ? <Switch /> : null;\n}\nexport async function hint(userId: number) {\n  const hints = await isFeatureEnabled(HTPR_9009_NAMED_FLAG, userId).catch(() => false);\n  return render(hints);\n}\nexport async function named(userId: number) {\n  return Boolean(userId) && await isFeatureEnabled("htpr-9009-named", userId);\n}\n';
const SCOPED = 'import { useFlag } from "@/hooks/useFlag";\nimport { HTPR_9010_SCOPED_FLAG } from "@/lib/flags/keys";\ntype RowProps = { contrast: boolean };\nfunction Row({ contrast }: RowProps) {\n  return <div className={contrast ? "on" : "off"} />;\n}\nexport function Menu() {\n  const contrast = useFlag(HTPR_9010_SCOPED_FLAG);\n  return <Row contrast={contrast} />;\n}\n';
const DIRECTIVE = 'import { getSessionUser } from "@/lib/auth/getSessionUser";\n// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- Server page gates the screen.\nimport { isFeatureEnabled } from "@/lib/flags";\nimport { HTPR_9011_PAGE_FLAG } from "@/lib/flags/keys";\nexport default async function Page() {\n  const user = await getSessionUser();\n  if (!(await isFeatureEnabled(HTPR_9011_PAGE_FLAG, user.id))) notFound();\n  return <Screen />;\n}\n';
const TYPED = 'import { isFeatureEnabled } from "@/lib/flags";\nimport { HTPR_9012_COPY_FLAG } from "@/lib/flags/keys";\ntype Variant = { correctExpiry: boolean };\nexport async function send(userId: number) {\n  const correctExpiry = await isFeatureEnabled(HTPR_9012_COPY_FLAG, userId);\n  const variant: Variant = { correctExpiry };\n  return variant;\n}\n';
const PLAN = 'import { isFeatureEnabled } from "@/lib/flags";\nimport { HTPR_9013_PLAN_FLAG } from "@/lib/flags/definitions/htpr-9013-plan";\nexport async function planMode(teamId: string, userId?: number) {\n  try {\n    return await isFeatureEnabled(HTPR_9013_PLAN_FLAG, (await teamOwner(teamId)).userId) ? "plan" : "legacy";\n  } catch {\n    return "strict";\n  }\n}\n';
const assertFold = (folded, gone, kept) => {
  assert.equal(typeof folded, "string");
  for (const text of gone) assert.ok(!folded.includes(text), `still has ${text}`);
  for (const text of kept) assert.ok(folded.includes(text), `missing ${text}`);
};

test("folds dynamic flag imports, Promise.all pairs and empties the bindings they leave", async () => {
  assertFold(await fold("src/lib/dynamic.ts", DYNAMIC, "HTPR_9005_DYN_FLAG"), ["HTPR_9005_DYN_FLAG", "htpr-9005-dyn", 'await import("@/lib/flags/keys")'], ['export async function realError(userId: number) {\n  return true;\n}',
    'const { HTPR_9006_KEEP_FLAG, isFeatureEnabled } = await import("@/lib/flags");\n  start();', "return { dyn: true, keep: await isFeatureEnabled(HTPR_9006_KEEP_FLAG, userId) };", "  try {\n    return true;\n  } catch {",
    'const [{ isFeatureEnabled }, { HTPR_9006_KEEP_FLAG }] = await Promise.all([\n    import("@/lib/flags"),\n    import("@/lib/flags/definitions/htpr-9006-keep"),\n  ]);', "export async function upstash(userId: number) {\n  return withSnapshot(() => Promise.resolve(true));\n}"]);
});

test("folds non-awaited reads, catch chains, member reads and loader callbacks", async () => {
  assertFold(await fold("src/lib/sync.ts", SYNC, "HTPR_9007_SYNC_FLAG"), ["HTPR_9007_SYNC_FLAG", "isFeatureEnabled", "import {"], ["export function standalone(userId: number): Promise<boolean> {\n  return Promise.resolve(true);\n}",
    "Promise.all([load(userId), Promise.resolve(true)])", "export async function archive(userId: number) {\n  await archiveAll();\n  return null;\n}", "export async function caching(userId: number) {\n  return true;\n}"]);
});

test("folds featureFlagCandidateUserIds null checks and same-valued ternaries", async () => {
  assertFold(await fold("src/lib/candidates.ts", CANDIDATES, "HTPR_9008_CANDIDATES_FLAG"), ["HTPR_9008_CANDIDATES_FLAG", "featureFlagCandidateUserIds", "isFeatureEnabled", "@/lib/flags"],
    ["    enabled = true;\n", "export async function partial() {\n  return false;\n}", "export async function plain(userId?: number) {\n  return true;\n}"]);
});

test("folds string-literal keys and a local key constant only when the key is passed", async () => {
  assertFold(await fold("src/components/Menu.tsx", NAMED, "HTPR_9009_NAMED_FLAG", "htpr-9009-named"), ["HTPR_9009_NAMED_FLAG", "htpr-9009-named", "useFlag", "isFeatureEnabled"],
    ["export function Menu() {\n  return <Switch />;\n}", "return render(true);", "return Boolean(userId);"]);
  assert.equal(await fold("src/components/Menu.tsx", NAMED, "HTPR_9009_NAMED_FLAG"), null);
  const literalOnly = 'import { useFlag } from "@/hooks/useFlag";\nexport function Menu() {\n  return useFlag("htpr-9009-named") ? <Switch /> : null;\n}\n';
  assert.equal(await fold("src/components/Menu.tsx", literalOnly, "HTPR_9009_NAMED_FLAG"), literalOnly);
  assert.equal(await fold("src/components/Menu.tsx", literalOnly, "HTPR_9009_NAMED_FLAG", "htpr-9009-named"), "export function Menu() {\n  return <Switch />;\n}\n");
});

test("replaces a flag variable only inside its own scope and falls back on a shadowed name", async () => {
  assertFold(await fold("src/components/Menu.tsx", SCOPED, "HTPR_9010_SCOPED_FLAG"), ["HTPR_9010_SCOPED_FLAG", "useFlag", "const contrast"],
    ["type RowProps = { contrast: boolean };", "function Row({ contrast }: RowProps) {", 'className={contrast ? "on" : "off"}', "<Row contrast={true} />"]);
  const shadowed = SCOPED.replace("  return <Row contrast={contrast} />;", "  const rows = items.map((contrast) => contrast.id);\n  return <Row contrast={contrast} rows={rows} />;");
  assertFold(await fold("src/components/Menu.tsx", shadowed, "HTPR_9010_SCOPED_FLAG"), ["HTPR_9010_SCOPED_FLAG", "useFlag"],
    ["const contrast = true;", "const rows = items.map((contrast) => contrast.id);", "<Row contrast={contrast} rows={rows} />"]);
  assertFold(await fold("src/app/api/send/route.ts", TYPED, "HTPR_9012_COPY_FLAG"), ["HTPR_9012_COPY_FLAG", "true: boolean"], ["type Variant = { correctExpiry: boolean };", "{ correctExpiry: true }"]);
});

test("drops the eslint-disable-next-line line above a removed import", async () => {
  const expected = 'import { getSessionUser } from "@/lib/auth/getSessionUser";\nexport default async function Page() {\n  const user = await getSessionUser();\n  return <Screen />;\n}\n';
  assert.equal(await fold("src/app/pages/page.tsx", DIRECTIVE, "HTPR_9011_PAGE_FLAG"), expected);
});

test("bulk retire passes the flag key so string-literal consumers count as foldable", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bulk-retire-flags-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (file, source) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), source); };
  write("src/lib/flags/definitions/htpr-8005-named.ts", 'export const HTPR_8005_NAMED_FLAG = "htpr-8005-named";\nexport default { key: HTPR_8005_NAMED_FLAG, shippedOn: "2020-01-01", description: "Fixture.", kind: "feature" } as const;\n');
  write("src/components/Named.tsx", 'import { useFlag } from "@/hooks/useFlag";\nexport function Named() {\n  return useFlag("htpr-8005-named") ? <Switch /> : null;\n}\n');
  write("flags.json", JSON.stringify([{ key: "htpr-8005-named", mode: "EVERYONE", keep: false, kind: "feature", releasedAt: "2020-01-01T00:00:00Z" }]));
  const summary = await (await codemod).bulkRetireFlags({ root, argv: ["--flag-states", "flags.json", "--dry-run"] });
  assert.deepEqual([summary.totalDue, summary.foldableCount, summary.selected], [1, 1, ["htpr-8005-named"]]);
});

test("keeps a flag read whose extra argument calls code that can throw and preserves awaited lookups", async () => {
  const owner = "(await teamOwner(teamId)).userId";
  assertFold(await fold("src/lib/plan.ts", PLAN, "HTPR_9013_PLAN_FLAG"), ["HTPR_9013_PLAN_FLAG", "isFeatureEnabled", "legacy"], ['    await teamOwner(teamId);\n    return "plan";\n']);
  for (const argument of ["ownerOf(teamId)", "...ownerIds"]) assert.equal(await fold("src/lib/plan.ts", PLAN.replace(owner, argument), "HTPR_9013_PLAN_FLAG"), null, argument);
  assertFold(await fold("src/lib/plan.ts", PLAN.replace(owner, "userId ?? Number(process.env.OWNER_ID)"), "HTPR_9013_PLAN_FLAG"), ["HTPR_9013_PLAN_FLAG", "isFeatureEnabled"], ['    return "plan";\n']);
});
