const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.resolve(__dirname, "..");

const ROUTES = [
  "src/app/api/projects/[projectId]/github/route.ts",
  "src/app/api/projects/auto-archive/route.ts",
  "src/app/api/projects/planning/route.ts",
  "src/app/api/projects/staleness/route.ts",
  "src/app/api/projects/time-tracking/route.ts",
  "src/app/api/notifications/inbox-zero/execute/route.ts",
  "src/app/api/notifications/inbox-zero/preview/route.ts",
  "src/app/api/notifications/inbox-zero/undo/route.ts",
  "src/app/api/notifications/project-mute/route.ts",
];

const ZOD_IMPORT = /import\s*\{[^}]*\bz\b[^}]*\}\s*from\s*["']zod["']/;

const source = (route) => readFileSync(path.join(root, route), "utf8");

test("all 9 project and inbox routes import zod and parse with safeParse", () => {
  assert.equal(ROUTES.length, 9);
  for (const route of ROUTES) {
    const code = source(route);
    assert.match(code, ZOD_IMPORT, `${route} must import z from zod`);
    assert.match(code, /safeParse\(/, `${route} must validate with safeParse`);
  }
});

test("every validated route answers a failed parse instead of reading raw JSON", () => {
  for (const route of ROUTES) {
    assert.match(
      source(route),
      /if \(!\s*\w+\.success\)/,
      `${route} must branch on the parse result`,
    );
  }
});

test("no validated route keeps an untyped body cast", () => {
  for (const route of ROUTES) {
    const code = source(route);
    assert.doesNotMatch(
      code,
      /body\s*=\s*\(await request\.json\(\)\) as/,
      `${route} must use parsed data`,
    );
    assert.doesNotMatch(
      code,
      /body = await request\.json\(\);/,
      `${route} must guard JSON parsing`,
    );
  }
});
