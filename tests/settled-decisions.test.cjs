const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { dirname, join, resolve } = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const root = resolve(__dirname, "..");
const gate = join(root, "scripts/check-settled-decisions.mjs");
const load = () => import(pathToFileURL(gate).href);
const FILE = join(".claude", "reference", "settled-decisions.json");

function sandbox(mutate) {
  const dir = mkdtempSync(join(tmpdir(), "settled-decisions-"));
  const data = JSON.parse(readFileSync(join(root, FILE), "utf8"));
  mutate(data);
  mkdirSync(join(dir, ".claude", "reference"), { recursive: true });
  writeFileSync(join(dir, FILE), JSON.stringify(data, null, 2));
  for (const decision of data.decisions) {
    for (const path of decision.liveEvidence ?? []) {
      if (!existsSync(join(root, path))) continue;
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), "");
    }
  }
  return dir;
}

const reasks = [
  ["Waiting on your pick between Option 1 and Option 2 for AI auto-release", "option-1-ai-auto-release"],
  ["Pick Option 1 or Option 2 for AI auto release", "option-1-ai-auto-release"],
  ["reply yes to exempt deleted flag definition files from the 400 line pull request size cap", "flag-deletion-size-exemption"],
  ["Can you give wireframe sign-off before we code this modal?", "no-wireframe-signoff"],
  ["Please turn on the Owner + QA flag for yourself so we can test", "no-ask-owner-qa-toggle"],
  ["Can you enable the Owner + QA switch?", "no-ask-owner-qa-toggle"],
];

test("the live decisions file validates", async () => {
  const { validateSettledDecisions } = await load();
  assert.deepEqual(validateSettledDecisions(root), []);
});

test("a liveEvidence file that is gone fails the check", async () => {
  const { validateSettledDecisions } = await load();
  const dir = sandbox((data) => data.decisions[0].liveEvidence.push("src/lib/settled-gone.ts"));
  try {
    const problems = validateSettledDecisions(dir);
    assert.ok(problems.some((problem) => problem.includes("src/lib/settled-gone.ts")), problems.join("\n"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a reaskPattern that does not compile fails the check", async () => {
  const { validateSettledDecisions } = await load();
  const dir = sandbox((data) => data.decisions[0].reaskPatterns.push("[unclosed"));
  try {
    const problems = validateSettledDecisions(dir);
    assert.ok(problems.some((problem) => problem.includes("[unclosed")), problems.join("\n"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("every settled decision refuses the real re-ask that produced it", async () => {
  const { findSettledQuestionViolations, loadSettledDecisions } = await load();
  const { decisions } = loadSettledDecisions(root);
  for (const [text, id] of reasks) {
    assert.deepEqual(findSettledQuestionViolations(text, decisions).map((violation) => violation.id), [id], text);
  }
});

test("legitimate new questions and status updates pass", async () => {
  const { findSettledQuestionViolations, loadSettledDecisions } = await load();
  const { decisions } = loadSettledDecisions(root);
  for (const text of [
    "Should we approve a $50/mo third-party email add-on?",
    "Option 1 auto-release is already live in production.",
    "The wireframe sign-off step is retired; visible UI ships behind its Owner + QA flag.",
  ]) {
    assert.deepEqual(findSettledQuestionViolations(text, decisions), [], text);
  }
});

test("negated and declarative toggle mentions are not re-asks", async () => {
  const { findSettledQuestionViolations, loadSettledDecisions } = await load();
  const { decisions } = loadSettledDecisions(root);
  for (const text of [
    "Do not turn on the Owner + QA flag; it already defaults there.",
    "Never ask Valentin to enable Owner + QA.",
    "Please do not turn on the Owner + QA flag.",
    "Do not ask Valentin to enable Owner + QA.",
  ]) {
    assert.deepEqual(findSettledQuestionViolations(text, decisions), [], text);
  }
  for (const text of ["Please turn on the Owner + QA flag for yourself so we can test", "Can you enable the Owner + QA switch?"]) {
    assert.deepEqual(findSettledQuestionViolations(text, decisions).map((violation) => violation.id), ["no-ask-owner-qa-toggle"], text);
  }
});

test("the command line validates the repo and refuses a re-ask with exit 5", () => {
  assert.equal(execFileSync(process.execPath, [gate], { cwd: root, encoding: "utf8", timeout: 60000 }), "");
  assert.throws(
    () => execFileSync(process.execPath, [gate, "--check-text", reasks[1][0]], { cwd: root, encoding: "utf8", timeout: 60000 }),
    (error) => error.status === 5 && error.stderr.includes("option-1-ai-auto-release") && error.stderr.includes("2026-12-03"),
  );
});

test("the command line reads stdin", () => {
  assert.throws(
    () => execFileSync(process.execPath, [gate, "--check-stdin"], {
      cwd: root, encoding: "utf8", input: reasks[2][0], timeout: 60000,
    }),
    (error) => error.status === 5 && error.stderr.includes("flag-deletion-size-exemption"),
  );
});
