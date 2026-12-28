const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const root = path.join(__dirname, "..");

const load = () => import("../scripts/check-file-size.mjs");

const legacyMaxLines = { "src/legacyA.ts": 1000, "src/legacyB.ts": 900 };

const legacyAtCeilings = Object.entries(legacyMaxLines).map(([file, lines]) => ({ file, lines }));

test("no legacy file holds a frozen ceiling", async () => {
  const { LEGACY_MAX_LINES } = await load();
  assert.deepEqual(LEGACY_MAX_LINES, {});
});

test("no source file under src/ is over its line ceiling", async () => {
  const { findOversized } = await load();
  const violations = findOversized(root);
  assert.deepEqual(violations.map(({ file }) => file), []);
});

test("countLines counts lines with and without a trailing newline", async () => {
  const { countLines } = await load();
  assert.equal(countLines(""), 0);
  assert.equal(countLines("a"), 1);
  assert.equal(countLines("a\nb\n"), 2);
  assert.equal(countLines("a\nb"), 2);
});

test("a new file over MAX_LINES fails while one at MAX_LINES passes", async () => {
  const { evaluateSizes, MAX_LINES } = await load();
  const over = { file: "src/newFile.ts", lines: MAX_LINES + 1 };
  const atLimit = { file: "src/newFile.ts", lines: MAX_LINES };
  assert.deepEqual(evaluateSizes([over]), [{ ...over, limit: MAX_LINES }]);
  assert.deepEqual(evaluateSizes([atLimit]), []);
  assert.deepEqual(evaluateSizes([...legacyAtCeilings, over], legacyMaxLines), [
    { ...over, limit: MAX_LINES },
  ]);
  assert.deepEqual(evaluateSizes([...legacyAtCeilings, atLimit], legacyMaxLines), []);
});

test("a legacy file one line past its frozen ceiling fails and at the ceiling passes", async () => {
  const { evaluateSizes } = await load();
  const [{ file, lines: ceiling }, ...others] = legacyAtCeilings;
  assert.deepEqual(evaluateSizes(legacyAtCeilings, legacyMaxLines), []);
  assert.deepEqual(
    evaluateSizes([{ file, lines: ceiling + 1 }, ...others], legacyMaxLines),
    [{ file, lines: ceiling + 1, limit: ceiling }],
  );
});

test("a stale legacy entry fails when the file is gone or already under MAX_LINES", async () => {
  const { evaluateSizes, MAX_LINES } = await load();
  const [gone, kept] = legacyAtCeilings;
  assert.deepEqual(evaluateSizes([kept], legacyMaxLines), [
    { file: gone.file, lines: 0, limit: MAX_LINES, stale: true },
  ]);
  assert.deepEqual(
    evaluateSizes([gone, { file: kept.file, lines: MAX_LINES }], legacyMaxLines),
    [{ file: kept.file, lines: MAX_LINES, limit: MAX_LINES, stale: true }],
  );
});
