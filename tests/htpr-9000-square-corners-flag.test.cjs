const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { Linter } = require("eslint");
const { createJiti } = require("jiti");

const root = path.resolve(__dirname, "..");
const jiti = createJiti(__filename, { alias: { "@": path.join(root, "src") } });
const themePreferences = jiti("../src/lib/themePreferences.ts");
const { default: flag, HTPR_9000_SQUARE_CORNERS_FLAG } = jiti("../src/lib/flags/definitions/htpr-9000-square-corners.ts");

test("HTPR-9000 ships as a bugfix flag held at Owner + QA for design QA", () => {
  assert.equal(HTPR_9000_SQUARE_CORNERS_FLAG, "htpr-9000-square-corners");
  assert.equal(flag.key, HTPR_9000_SQUARE_CORNERS_FLAG);
  assert.equal(flag.kind, "bugfix");
  assert.equal(flag.defaultMode, "OWNER_AND_QA");
});

test("the root class is ht-square-corners and only non-Rounded themes use it", () => {
  assert.equal(themePreferences.SQUARE_CORNERS_CLASS, "ht-square-corners");
  assert.equal(themePreferences.usesSquareCorners(true, "porcelain"), true);
  assert.equal(themePreferences.usesSquareCorners(false, "porcelain"), false);
  assert.equal(themePreferences.usesSquareCorners(true, "rounded-light"), false);
  assert.equal(themePreferences.usesSquareCorners(true, "rounded-dark"), false);
});

test("the flag-on corner class passes the style-guide radius lint", async () => {
  const { styleGuideLintConfig } = await import("../eslint-local-rules/style-guide.mjs");
  const config = {
    ...styleGuideLintConfig,
    files: ["**/*.tsx"],
    rules: { ...styleGuideLintConfig.rules, "hypertask-style/no-forbidden-utilities": ["error", { ignoreRadiusBaseline: true }] },
  };
  const messages = new Linter().verify(
    '<button className="rounded-full [.ht-square-corners_&]:rounded-[4px]"><span className="rounded-full [.ht-square-corners_&]:rounded-[2px]" /></button>;',
    [config],
    { filename: "src/components/TestComponent.tsx" },
  );
  assert.deepEqual(messages, []);
});
