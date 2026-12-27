const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { Linter } = require("eslint");
const { createJiti } = require("jiti");

const root = path.resolve(__dirname, "..");
const jiti = createJiti(__filename, { alias: { "@": path.join(root, "src") } });
const themePreferences = jiti("../src/lib/themePreferences.ts");

test("the root class is ht-square-corners and only non-Rounded themes use it", () => {
  assert.equal(themePreferences.SQUARE_CORNERS_CLASS, "ht-square-corners");
  assert.equal(themePreferences.usesSquareCorners(true, "porcelain"), true);
  assert.equal(themePreferences.usesSquareCorners(false, "porcelain"), false);
  assert.equal(themePreferences.usesSquareCorners(true, "rounded-light"), false);
  assert.equal(themePreferences.usesSquareCorners(true, "rounded-dark"), false);
});

test("the square corner class passes the style-guide radius lint", async () => {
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
