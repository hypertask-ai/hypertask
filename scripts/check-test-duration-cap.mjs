import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { discoverTestFiles } from "./test-inventory.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BUDGET = path.join(root, "config/ci-time-budget.json");
const WEIGHTS = path.join(root, "config/test-duration-weights.json");
const USAGE = "Usage: check-test-duration-cap.mjs --check-static [--budget FILE] [--weights FILE] | --report FILE [--budget FILE]";
const DAY_MS = 86400000;

const isPositive = (value) => Number.isFinite(value) && value > 0;
const seconds = (ms) => (ms / 1000).toFixed(1);

export function extractTestWorkMs(report) {
  const ownProcess = (report.files ?? [])
    .filter((row) => !row.lane)
    .map((row) => ({ file: row.file, workMs: Number(row.durationMs) / (Number(row.concurrency) || 1) }));
  const shared = (report.sharedFiles ?? []).map((row) => ({ file: row.file, workMs: Number(row.testMs) }));
  return [...ownProcess, ...shared].filter(({ file, workMs }) => file && Number.isFinite(workMs));
}

export function checkDurationReport(report, budget) {
  const tests = extractTestWorkMs(report);
  const violations = tests
    .map(({ file, workMs }) => ({
      file,
      workMs,
      limitMs: budget.slowTestAllowlist[file] ?? budget.maxSingleTestWorkMs,
      allowlisted: Object.hasOwn(budget.slowTestAllowlist, file),
    }))
    .filter(({ workMs, limitMs }) => workMs > limitMs);
  return { ok: violations.length === 0, violations, checkedCount: tests.length };
}

export function checkStaticBudget({ budget, weights, supportedTests, nowMs = Date.now() }) {
  const errors = [];
  const warnings = [];
  const { maxSingleTestWorkMs, slowTestAllowlist, weightsFreshness } = budget;

  if (!isPositive(maxSingleTestWorkMs)) errors.push("maxSingleTestWorkMs must be a positive number");
  const requiredNumbers = {
    weightsFreshness: ["maxUnweightedTests", "warnUnweightedTests", "maxAgeDaysWarn"],
    workflowBudgetsSec: ["ciTestsP50", "ciTestsP90", "shardSkewRatio", "verifierP50", "verifierP90"],
  };
  for (const [section, keys] of Object.entries(requiredNumbers)) {
    for (const key of keys) {
      if (!isPositive(budget[section]?.[key])) errors.push(`${section}.${key} must be a positive number`);
    }
  }

  const supported = new Set(supportedTests);
  for (const [file, capMs] of Object.entries(slowTestAllowlist ?? {})) {
    if (!supported.has(file)) errors.push(`slowTestAllowlist names ${file}, which is not a committed test; remove the entry`);
    if (!Number.isFinite(capMs) || capMs <= maxSingleTestWorkMs) {
      errors.push(`slowTestAllowlist cap for ${file} must be a number above ${maxSingleTestWorkMs}ms; remove the entry if the test is now fast`);
    }
  }

  const unweighted = supportedTests.filter((file) => !Object.hasOwn(weights.files, file));
  const refresh = "refresh config/test-duration-weights.json with scripts/test-duration-weights.mjs";
  if (unweighted.length > weightsFreshness?.maxUnweightedTests) {
    errors.push(`${unweighted.length} tests lack duration weights (limit ${weightsFreshness.maxUnweightedTests}); ${refresh}`);
  } else if (unweighted.length > weightsFreshness?.warnUnweightedTests) {
    warnings.push(`${unweighted.length} tests lack duration weights (warning at ${weightsFreshness.warnUnweightedTests}); ${refresh}`);
  }

  const latestDate = (String(weights.source ?? "").match(/\d{4}-\d{2}-\d{2}/g) ?? []).sort().at(-1);
  const ageDays = latestDate ? (nowMs - Date.parse(`${latestDate}T00:00:00Z`)) / DAY_MS : 0;
  if (ageDays > weightsFreshness?.maxAgeDaysWarn) {
    warnings.push(`duration weights date from ${latestDate}, over ${weightsFreshness.maxAgeDaysWarn} days ago; ${refresh}`);
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    unweightedCount: unweighted.length,
    totalTests: supportedTests.length,
  };
}

const readJson = async (file) => JSON.parse(await readFile(file, "utf8"));

function argValue(argv, flag) {
  const index = argv.indexOf(flag);
  if (index < 0) return undefined;
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${flag} needs a file. ${USAGE}`);
  return value;
}

async function runStatic(budget, weightsFile) {
  const { supported } = await discoverTestFiles({ root, testsRoot: path.join(root, "tests") });
  const result = checkStaticBudget({ budget, weights: await readJson(weightsFile), supportedTests: supported });
  for (const warning of result.warnings) console.log(`::warning::${warning}`);
  for (const error of result.errors) console.error(`test-duration-budget: ${error}`);
  if (result.ok) console.log(`test-duration-budget: passed (${result.totalTests} tests, ${result.unweightedCount} without weights)`);
  return result.ok;
}

async function runReport(budget, reportFile) {
  const { ok, violations, checkedCount } = checkDurationReport(await readJson(reportFile), budget);
  for (const { file, workMs, limitMs, allowlisted } of violations) {
    const kind = allowlisted ? "allowlisted cap" : "single test cap";
    console.error(`${file} took ${seconds(workMs)}s, over its ${seconds(limitMs)}s ${kind}. Speed it up or split it into smaller test files; do not raise the cap in config/ci-time-budget.json.`);
  }
  if (ok) console.log(`test-duration-cap: passed (${checkedCount} tests)`);
  return ok;
}

async function main(argv) {
  const budget = await readJson(argValue(argv, "--budget") ?? BUDGET);
  const reportFile = argValue(argv, "--report");
  if (argv.includes("--check-static")) return runStatic(budget, argValue(argv, "--weights") ?? WEIGHTS);
  if (reportFile) return runReport(budget, reportFile);
  throw new Error(USAGE);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (!await main(process.argv.slice(2))) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
