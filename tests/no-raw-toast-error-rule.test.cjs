const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const test = require("node:test");
const { Linter } = require("eslint");
const parser = require("@typescript-eslint/parser");

const root = resolve(__dirname, "..");
const rulePromise = import("../eslint-local-rules/no-raw-toast-error.mjs");
const ruleId = "hypertask-errors/no-raw-toast-error";
const message = "Raw toast.error hides failures from tracking. Call notifyError(error, { action, fallback }) from @/lib/errors/userError instead.";

async function lint(source, file = "src/lib/scratch/toast.ts") {
  const { noRawToastErrorLintConfig } = await rulePromise;
  return new Linter({ cwd: root }).verify(source, [
    { files: ["**/*.{ts,tsx,js,jsx,mjs,cjs}"], languageOptions: { parser, parserOptions: { ecmaFeatures: { jsx: true } } } },
    noRawToastErrorLintConfig,
  ], { filename: resolve(root, file), allowInlineConfig: false });
}

const rawErrors = (count) => [
  'import toast from "react-hot-toast";',
  ...Array.from({ length: count }, (_, index) => `toast.error("Failure ${index + 1}");`),
].join("\n");

for (const extension of ["ts", "tsx", "js", "jsx", "mjs", "cjs"]) {
  test(`new raw toast.error calls in .${extension} files fail the ratchet`, async () => {
    const { newRawToastErrorFindings } = await rulePromise;
    const source = `${rawErrors(1)}\n${extension.endsWith("x") ? "const view = <div />;" : ""}`;
    const findings = newRawToastErrorFindings(null, source, `src/components/example.${extension}`);
    assert.equal(findings.length, 1);
    assert.equal(findings[0].ruleId, ruleId);
    assert.equal(findings[0].message, message);
  });
}

for (const [imports, call] of [
  ["", 'toast.error("Failure")'],
  ["", 'toast["error"]("Failure")'],
  ['import hotToast from "react-hot-toast";', 'hotToast.error("Failure")'],
  ['import hotToast from "react-hot-toast";', 'hotToast["error"]("Failure")'],
  ['import { toast as t } from "react-hot-toast";', 't.error("Failure")'],
  ['import { default as t } from "react-hot-toast";', 't.error("Failure")'],
  ['import * as rht from "react-hot-toast";', 'rht.default.error("Failure")'],
  ['import * as rht from "react-hot-toast";', 'rht.toast.error("Failure")'],
  ['import * as rht from "react-hot-toast";', 'rht["toast"]["error"]("Failure")'],
]) {
  test(`${imports || "unaliased toast"} ${call} is flagged`, async () => {
    const findings = await lint(`${imports}\n${call};`);
    assert.equal(findings.length, 1);
    assert.equal(findings[0].ruleId, ruleId);
    assert.equal(findings[0].message, message);
    assert.equal(findings[0].severity, 1);
  });
}

for (const source of [
  'import toast from "react-hot-toast"; toast.success("Saved");',
  'import t from "react-hot-toast"; t.success("Saved");',
  'import * as rht from "react-hot-toast"; rht.toast.success("Saved");',
  'import { notifyError } from "@/lib/errors/userError"; notifyError(error, { action: "save", fallback: "Try again" });',
  'import logger from "other-library"; logger.error("Failure");',
  'import { other as t } from "react-hot-toast"; t.error("Failure");',
  'import * as rht from "other-library"; rht.toast.error("Failure");',
  'import t from "react-hot-toast"; function save(t) { t.error("Failure"); }',
  'import toast from "react-hot-toast"; const method = "success"; toast[method]("Saved");',
]) {
  test(`${source} remains allowed`, async () => {
    assert.deepEqual(await lint(source), []);
  });
}

test("the tracked error handler is exempt in editors and the ratchet", async () => {
  const { newRawToastErrorFindings } = await rulePromise;
  const file = "src/lib/errors/userError.ts";
  assert.deepEqual(await lint(rawErrors(1), file), []);
  assert.deepEqual(newRawToastErrorFindings(null, rawErrors(1), file), []);
});

test("legacy counts may stay equal or shrink without a baseline file", async () => {
  const { newRawToastErrorFindings } = await rulePromise;
  const file = "src/lib/scratch/toast.ts";
  assert.deepEqual(newRawToastErrorFindings(rawErrors(2), rawErrors(2), file), []);
  assert.deepEqual(newRawToastErrorFindings(rawErrors(2), `const unrelated = 1;\n${rawErrors(2)}`, file), []);
  assert.deepEqual(newRawToastErrorFindings(rawErrors(2), rawErrors(2).replace("Failure 1", "Changed"), file), []);
  assert.deepEqual(newRawToastErrorFindings(rawErrors(2), rawErrors(1), file), []);
  assert.deepEqual(newRawToastErrorFindings(rawErrors(2), "", file), []);
});

test("increasing the count by one returns the extra finding", async () => {
  const { newRawToastErrorFindings } = await rulePromise;
  const findings = newRawToastErrorFindings(rawErrors(2), rawErrors(3), "src/lib/scratch/toast.ts");
  assert.equal(findings.length, 1);
  assert.equal(findings[0].ruleId, ruleId);
  assert.equal(findings[0].line, 4);
  assert.equal(findings[0].message, message);
});

test("inserting a new raw error before legacy calls reports the inserted line", async () => {
  const { newRawToastErrorFindings } = await rulePromise;
  const baseSource = rawErrors(2);
  const [importLine, ...legacyLines] = baseSource.split("\n");
  const headSource = [importLine, 'toast.error("New failure");', ...legacyLines].join("\n");
  const findings = newRawToastErrorFindings(baseSource, headSource, "src/lib/scratch/toast.ts");
  assert.equal(findings.length, 1);
  assert.equal(findings[0].ruleId, ruleId);
  assert.equal(findings[0].line, 2);
  assert.equal(findings[0].message, message);
});

test("duplicating a legacy raw error reports the added line", async () => {
  const { newRawToastErrorFindings } = await rulePromise;
  const baseSource = rawErrors(2);
  const headSource = baseSource.replace('toast.error("Failure 1");', 'toast.error("Failure 1");\ntoast.error("Failure 1");');
  const findings = newRawToastErrorFindings(baseSource, headSource, "src/lib/scratch/toast.ts");
  assert.equal(findings.length, 1);
  assert.equal(findings[0].ruleId, ruleId);
  assert.equal(findings[0].line, 3);
  assert.equal(findings[0].message, message);
});

test("unparseable head source fails even when legacy violations exist", async () => {
  const { newRawToastErrorFindings } = await rulePromise;
  const findings = newRawToastErrorFindings(rawErrors(2), "export const broken = (", "src/lib/scratch/toast.ts");
  assert.equal(findings.length, 1);
  assert.equal(findings[0].fatal, true);
});

test("inline suppressions cannot hide new raw error calls", async () => {
  const { newRawToastErrorFindings } = await rulePromise;
  const findings = newRawToastErrorFindings(null, `/* eslint-disable ${ruleId} */\n${rawErrors(1)}`, "src/lib/scratch/toast.ts");
  assert.equal(findings.length, 1);
  assert.equal(findings[0].ruleId, ruleId);
});

test("CI runs the guard on the exact PR commits in its own static lane", () => {
  const yaml = require("js-yaml");
  const workflow = yaml.load(readFileSync(resolve(root, ".github/workflows/ci-tests.yml"), "utf8"));
  const launcher = workflow.jobs["ci-checks"].steps.find((step) => step.name === "Run independent static checks");
  const lane = launcher.run.split("lane_no_raw_toast_error() {")[1]?.split("}")[0];
  assert.ok(lane?.includes('node scripts/check-no-raw-toast-error.mjs "$BASE_SHA" "$HEAD_SHA"'));
  assert.ok(launcher.run.includes("run_lane no-raw-toast-error"));
  assert.equal(launcher.env.BASE_SHA, "${{ github.event.pull_request.base.sha }}");
  assert.equal(launcher.env.HEAD_SHA, "${{ github.event.pull_request.head.sha }}");
});
