const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const root = path.join(__dirname, "..");

const load = () => import("../scripts/check-file-size.mjs");

const atCeilings = (LEGACY_MAX_LINES) =>
  Object.entries(LEGACY_MAX_LINES).map(([file, lines]) => ({ file, lines }));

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
  const { evaluateSizes, LEGACY_MAX_LINES, MAX_LINES } = await load();
  const baseline = atCeilings(LEGACY_MAX_LINES);
  assert.deepEqual(
    evaluateSizes([...baseline, { file: "src/newFile.ts", lines: MAX_LINES + 1 }]),
    [{ file: "src/newFile.ts", lines: MAX_LINES + 1, limit: MAX_LINES }],
  );
  assert.deepEqual(evaluateSizes([...baseline, { file: "src/newFile.ts", lines: MAX_LINES }]), []);
});

test("a legacy file one line past its frozen ceiling fails and at the ceiling passes", async () => {
  const { evaluateSizes, LEGACY_MAX_LINES } = await load();
  const file = "src/components/RTE/Components/InlineDraftAiFloat.tsx";
  const ceiling = LEGACY_MAX_LINES[file];
  assert.equal(typeof ceiling, "number");
  assert.deepEqual(evaluateSizes(atCeilings(LEGACY_MAX_LINES)), []);
  assert.deepEqual(
    evaluateSizes(
      atCeilings(LEGACY_MAX_LINES).map((entry) =>
        entry.file === file ? { file, lines: ceiling + 1 } : entry,
      ),
    ),
    [{ file, lines: ceiling + 1, limit: ceiling }],
  );
});

test("a stale LEGACY_MAX_LINES entry fails when the file is gone or already under MAX_LINES", async () => {
  const { evaluateSizes, LEGACY_MAX_LINES, MAX_LINES } = await load();
  const legacyFiles = Object.keys(LEGACY_MAX_LINES);
  const [gone, shrinkable = gone] = legacyFiles;
  assert.ok(gone);
  const withoutGone = atCeilings(LEGACY_MAX_LINES).filter(({ file }) => file !== gone);
  assert.deepEqual(
    evaluateSizes(withoutGone).map(({ file, stale }) => [file, stale]),
    [[gone, true]],
  );

  assert.ok(LEGACY_MAX_LINES[shrinkable] > MAX_LINES);
  const shrunk = atCeilings(LEGACY_MAX_LINES).map((entry) =>
    entry.file === shrinkable ? { file: shrinkable, lines: MAX_LINES } : entry,
  );
  assert.deepEqual(
    evaluateSizes(shrunk).map(({ file, stale }) => [file, stale]),
    [[shrinkable, true]],
  );
});
