const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require("node:fs");

const root = path.join(__dirname, "..");
const SLASH = "/";
const LINE_COMMENT = `${SLASH}${SLASH}`;
const METRIC_COUNT = 21;

const load = () => import("../scripts/ai-readiness-scorecard.mjs");

const write = (dir, rel, content) => {
  const full = path.join(dir, rel);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
};

const makeRepo = (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ai-readiness-scorecard-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  write(dir, "scripts/lib/skip-lists.json", JSON.stringify({}));
  write(
    dir,
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noUncheckedIndexedAccess: true,
        exactOptionalPropertyTypes: true,
        allowJs: false,
      },
    }),
  );
  write(
    dir,
    "scripts/check-file-size.mjs",
    "export const STATIC_DATA = new Set([]);\nexport const LEGACY_MAX_LINES = {};\n",
  );
  write(dir, "tests/rule.test.cjs", "module.exports = true;\n");
  write(
    dir,
    ".claude/reference/rule-checks.md",
    "| Rule | Enforced by |\n| --- | --- |\n| Clean rule | `tests/rule.test.cjs` |\n",
  );
  write(dir, "src/lib/clean.ts", "export const ok: number = 1;\n");
  write(
    dir,
    "src/app/api/valid/route.ts",
    'import { z } from "zod";\nconst Body = z.object({ id: z.string() });\nexport async function POST(req: Request) {\n  return Body.safeParse(await req.json());\n}\n',
  );
  execFileSync("git", ["add", "."], { cwd: dir });
  return dir;
};

const seedRegressions = (dir) => {
  write(dir, "eslint-local-rules/example-baseline.json", JSON.stringify({ a: 1, b: 2 }));
  write(dir, "eslint-local-rules/sneaky-baseline.json", JSON.stringify({ c: 1 }));
  write(
    dir,
    "scripts/lib/skip-lists.json",
    JSON.stringify({ "eslint-local-rules/example-baseline.json": { rule: "example/rule" } }),
  );
  write(dir, "tsconfig.json", JSON.stringify({ compilerOptions: { strict: true, allowJs: true } }));
  write(
    dir,
    "scripts/check-file-size.mjs",
    'export const STATIC_DATA = new Set([]);\nexport const LEGACY_MAX_LINES = {\n  "src/lib/big.ts": 1050,\n};\n',
  );
  write(
    dir,
    ".claude/reference/rule-checks.md",
    "| Rule | Enforced by |\n| --- | --- |\n| Gap rule | nothing yet |\n| Fake path rule | `tests/does-not-exist.test.cjs` |\n",
  );
  write(dir, "src/lib/big.ts", `${"export const x = 1;\n".repeat(1005)}export const y = x as any;\n`);
  write(
    dir,
    "src/lib/legacy.js",
    'import axios from "axios";\nimport nookies from "nookies";\nexport { axios, nookies };\n',
  );
  write(
    dir,
    "src/pages/api/old.ts",
    "export default function handler(req: any) {\n  return JSON.parse(req.body);\n}\n",
  );
  write(
    dir,
    "src/app/api/raw/route.js",
    "export async function POST(req) {\n  return JSON.parse(await req.json());\n}\n",
  );
  write(
    dir,
    "src/app/api/commented/route.ts",
    `import type { ZodType } from "zod";\nexport const schema: ZodType | null = null;\n${LINE_COMMENT} return schema.safeParse(await req.json());\nexport async function POST(req: Request) {\n  return await req.json();\n}\n`,
  );
  write(
    dir,
    "src/utils/controllers/leaked.ts",
    'import { NextRequest } from "next/server";\nexport type R = NextRequest;\n',
  );
  write(dir, "src/lib/mcp-server/old.ts", "export const legacyMcp = true;\n");
  write(dir, "src/hooks/With Space/a.ts", "export const s = 1;\n");
  write(dir, "src/models/Weird.ts/index.ts", "export const w = 1;\n");
  execFileSync("git", ["add", "."], { cwd: dir });
};

test("live repo measurement returns valid counts for all 21 metrics", async () => {
  const { measureRepo } = await load();
  const report = measureRepo(root);
  const metrics = Object.keys(report.metrics);
  assert.equal(metrics.length, METRIC_COUNT);
  for (const metric of metrics) {
    const value = report.metrics[metric];
    assert.ok(
      Number.isInteger(value) && value >= 0,
      `metric ${metric} must be a non-negative integer, got ${value}`,
    );
  }
  assert.equal(report.summary.trackedSrcCodeFiles > 0, true);
  assert.equal(report.metrics.brokenRuleGatePaths, 0);
});

test("clean synthetic repo measures 0 for all 21 metrics", async (t) => {
  const { measureRepo } = await load();
  const clean = measureRepo(makeRepo(t));
  const metrics = Object.keys(clean.metrics);
  assert.equal(metrics.length, METRIC_COUNT);
  for (const metric of metrics) {
    assert.equal(clean.metrics[metric], 0, `clean metric ${metric} must be 0`);
  }
});

test("seeded synthetic regressions fail every metric and every known bypass", async (t) => {
  const { compareScorecards, measureRepo } = await load();
  const dir = makeRepo(t);
  const clean = measureRepo(dir);
  seedRegressions(dir);
  const seeded = measureRepo(dir);

  const diff = compareScorecards(clean, seeded);
  assert.equal(diff.ok, false);
  const regressed = new Set(diff.regressions.map(({ metric }) => metric));
  for (const metric of Object.keys(clean.metrics)) {
    assert.ok(regressed.has(metric), `expected a seeded regression for ${metric}`);
  }
  assert.equal(seeded.metrics.unvalidatedAppJsonRoutes, 2);

  const swappedBaseline = {
    ...clean,
    metrics: { ...clean.metrics, missingStrictFlags: 1 },
    details: { ...clean.details, missingStrictFlags: ["allowJs:false"] },
  };
  const swappedCurrent = {
    ...clean,
    metrics: { ...clean.metrics, missingStrictFlags: 1 },
    details: { ...clean.details, missingStrictFlags: ["strict"] },
  };
  const swapped = compareScorecards(swappedBaseline, swappedCurrent);
  assert.equal(swapped.ok, false);
  assert.ok(swapped.regressions.some(({ metric }) => metric === "strictFlagDisabled:strict"));

  const deleted = {
    ...clean,
    summary: {
      ...clean.summary,
      trackedSrcCodeFiles: Math.floor(clean.summary.trackedSrcCodeFiles / 2),
    },
  };
  const massDeletion = compareScorecards(clean, deleted);
  assert.equal(massDeletion.ok, false);
  assert.ok(massDeletion.regressions.some(({ metric }) => metric === "massDeletionFloor"));
  assert.equal(compareScorecards(clean, deleted, { allowMassDeletion: true }).ok, true);
  assert.equal(compareScorecards(clean, deleted, { minFileRatio: 0.1 }).ok, true);
});

test("missing required inputs throw INCONCLUSIVE", async (t) => {
  const { measureRepo } = await load();
  const dir = makeRepo(t);
  rmSync(path.join(dir, "tsconfig.json"));
  assert.throws(
    () => measureRepo(dir),
    /INCONCLUSIVE: missing required input tsconfig\.json/,
  );
  rmSync(path.join(dir, "scripts/lib/skip-lists.json"));
  assert.throws(
    () => measureRepo(dir),
    /INCONCLUSIVE: missing required input scripts\/lib\/skip-lists\.json/,
  );
});

test("a schema constructor that never parses input still counts as a raw JSON route", async (t) => {
  const { measureRepo } = await load();
  const dir = makeRepo(t);
  write(
    dir,
    "src/app/api/constructor-only/route.ts",
    'import { z } from "zod";\nconst Body = z.object({ id: z.string() });\nexport async function POST(req: Request) {\n  const body = await req.json();\n  return Response.json({ body, known: Body.shape });\n}\n',
  );
  execFileSync("git", ["add", "."], { cwd: dir });

  const report = measureRepo(dir);

  assert.equal(report.metrics.unvalidatedAppJsonRoutes, 1);
});

test("outbound response json reads are not counted as raw request bodies", async (t) => {
  const { measureRepo } = await load();
  const dir = makeRepo(t);
  write(
    dir,
    "src/app/api/outbound/route.ts",
    'export async function GET() {\n  const response = await fetch("https://example.com/data");\n  const data = await response.json();\n  return Response.json(data);\n}\n',
  );
  write(
    dir,
    "src/app/api/outbound-res/route.ts",
    'export async function GET() {\n  const res = await fetch("https://example.com/data");\n  return Response.json(await res.json());\n}\n',
  );
  execFileSync("git", ["add", "."], { cwd: dir });

  const report = measureRepo(dir);

  assert.equal(report.metrics.unvalidatedAppJsonRoutes, 0);
});

test("config baselines count as skip lists while non-rule perf fixtures stay ignored", async (t) => {
  const { measureRepo } = await load();
  const dir = makeRepo(t);
  write(dir, "config/example-baseline.json", JSON.stringify({ entry: 1 }));
  write(
    dir,
    "config/app-project-performance-baseline.json",
    JSON.stringify({ "src/lib/clean.ts": { maxMs: 12 } }),
  );
  execFileSync("git", ["add", "."], { cwd: dir });

  const report = measureRepo(dir);

  assert.equal(report.metrics.unregisteredSkipLists, 1);
  assert.equal(report.metrics.skipListEntries, 1);
  assert.deepEqual(report.details.unregisteredSkipLists, ["config/example-baseline.json"]);
});

test("only tracked directories ending in .ts count, never untracked build output", async (t) => {
  const { measureRepo } = await load();
  const dir = makeRepo(t);
  write(dir, "src/models/Weird.ts/index.ts", "export const tracked = 1;\n");
  write(dir, "src/generated.types/index.ts", "export const untracked = 1;\n");
  execFileSync("git", ["add", "src/models/Weird.ts/index.ts"], { cwd: dir });

  const report = measureRepo(dir);

  assert.equal(report.metrics.tsNamedDirectories, 1);
  assert.deepEqual(report.details.tsNamedDirectories, ["src/models/Weird.ts"]);
});
