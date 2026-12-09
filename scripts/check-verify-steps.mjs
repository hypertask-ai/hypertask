import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  BOARD_PATH, PLAN_STEP_LIMIT, PR_BODY_LIMIT, TASK_PATH, VERIFY_SECTION_LIMIT, VIEWPORT_NAMES,
  changeReach, cookiesFromHeader, drivePlan, earlierPageExpectations, groundJourneys, groundingFiles, missedSurfaces,
  parsePlan, planAction, planExpect, readFeaturePages, readSmokeEnv, smokeDriveIds, verificationCandidates,
  verificationSection, verificationSteps, viewportExpect, withVerificationSteps,
} from "./pstack-verifier.mjs";

const groundLib = createRequire(import.meta.url)("./lib/pstack-ground.cjs");
const PROBES = ["__probe__", ["__probe__"]];
const USAGE = "usage: node scripts/check-verify-steps.mjs <pr-body.md|plan.json|-> [--base origin/production] [--run http://localhost:3000] [--env smoke.env] [--viewport desktop|phone]";

function quietly(work) {
  const log = console.log;
  console.log = () => {};
  try { return work(); } finally { console.log = log; }
}

function outcome(read, item) {
  try { return JSON.stringify(read(item)); } catch (error) { return `rejected: ${error.message}`; }
}

export function ignoredFields(read, item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) return [];
  const accepted = outcome(read, item);
  if (accepted.startsWith("rejected")) return [];
  return Object.keys(item).filter((key) => key !== "op" && PROBES.every((probe) => outcome(read, { ...item, [key]: probe }) === accepted));
}

function checkList(list, read, label, owner) {
  if (list != null && !Array.isArray(list)) return { findings: [`${owner}: "${label === "step" ? "actions" : "expect"}" is not a list, so the checker reads none of it`], kept: [] };
  const findings = [], kept = [];
  for (const [index, item] of (list ?? []).entries()) {
    const where = `${owner} ${label} ${index + 1}${item?.op ? ` ${item.op}` : ""}`;
    if (kept.length >= PLAN_STEP_LIMIT) { findings.push(`${where}: the checker keeps only the first ${PLAN_STEP_LIMIT} valid entries, so this never runs`); continue; }
    try { read(item); } catch (error) { findings.push(`${where}: ${error.message} in ${JSON.stringify(item)}`); continue; }
    kept.push(index + 1);
    const ignored = ignoredFields(read, item);
    if (ignored.length) findings.push(`${where}: the checker ignores ${ignored.map((key) => `"${key}"`).join(", ")} in ${JSON.stringify(item)}`);
  }
  return { findings, kept };
}

const readPlan = (raw) => quietly(() => parsePlan(JSON.stringify(raw)));

function checkPlan(raw, name) {
  const strict = raw?.byViewport != null;
  const lists = strict && typeof raw.byViewport === "object" ? Object.entries(raw.byViewport) : [["", raw]];
  const findings = [], positions = {};
  for (const [viewport, body] of lists) {
    const owner = viewport ? `${name} [${viewport}]` : name;
    const steps = checkList(body?.actions, planAction, "step", owner);
    const expects = checkList(body?.expect, strict ? viewportExpect : planExpect, "expect", owner);
    findings.push(...steps.findings, ...expects.findings);
    Object.assign(positions, { step: steps.kept, expect: expects.kept });
  }
  let plan = null;
  try { plan = readPlan(raw); } catch (error) { findings.push(`${name}: the checker rejects the whole plan: ${error.message}`); }
  if (!plan) return { plan, findings, positions };
  const ignored = ignoredFields(readPlan, raw);
  if (ignored.length) findings.push(`${name}: the checker ignores the plan field${ignored.length > 1 ? "s" : ""} ${ignored.map((key) => `"${key}"`).join(", ")}`);
  if (!plan.actions.length) findings.push(`${name}: no step survives, so the checker drives nothing`);
  findings.push(...earlierPageExpectations(plan).map((text) => `${name}: ${text}`));
  return { plan, findings, positions };
}

function journeysOf(raw) {
  if (!Array.isArray(raw?.journeys)) return [{ name: "change:primary", raw }];
  return raw.journeys.map((item, index) => ({
    name: String(item?.journey ?? `journey ${index + 1}`),
    raw: item?.byViewport ? { byViewport: item.byViewport } : { actions: item?.actions, expect: item?.expect },
  }));
}

function authorPosition(text, positions) {
  for (const [journey, held] of Object.entries(positions)) {
    if (!text.startsWith(`${journey} `)) continue;
    return text.replace(/^(\S+ (step|expect) )(\d+)/, (whole, head, label, index) => `${head}${held[label]?.[Number(index) - 1] ?? index}`);
  }
  return text;
}

function groundFindings(journeys, ground, positions = {}) {
  const review = groundJourneys(journeys, ground);
  return {
    journeys: review.journeys,
    findings: [...review.problems, ...review.dropped].map((text) => authorPosition(text, positions)),
    notes: review.readable ? [] : ["head source unread: no changed src/ file, so text and control-name checks were skipped (CI skips them too)"],
  };
}

function checkJson(text, ground) {
  let raw;
  try { raw = JSON.parse(text); } catch (error) { return { kind: "plan", journeys: [], findings: [`not valid JSON: ${error.message}`], notes: [] }; }
  const findings = [], planned = [], positions = {};
  for (const { name, raw: body } of journeysOf(raw)) {
    const checked = checkPlan(body, name);
    findings.push(...checked.findings);
    positions[name] = checked.positions;
    if (!checked.plan?.actions.length) continue;
    planned.push({ journey: name, actions: checked.plan.actions, expect: checked.plan.expect, ...(checked.plan.byViewport ? { byViewport: checked.plan.byViewport } : {}) });
    if (name.startsWith("change:") && ground.screens?.length) {
      const missed = missedSurfaces(checked.plan, ground.screens);
      if (missed.length) findings.push(`${name}: opens none of the screens this change touches; open one of ${missed.map((item) => item.route ?? item).slice(0, 4).join(", ")}`);
    }
  }
  const grounded = groundFindings(planned, ground, positions);
  return { kind: "plan", journeys: grounded.journeys, findings: [...findings, ...grounded.findings], notes: grounded.notes };
}

function checkMarkdown(text, ground) {
  const body = text.slice(0, PR_BODY_LIMIT);
  const findings = [];
  const notes = ["free-text steps go to the planning model; only the API calls below are read word for word"];
  if (text.length > PR_BODY_LIMIT && verificationSection(text, Infinity) !== verificationSection(body, Infinity)) findings.push(`the checker reads only the first ${PR_BODY_LIMIT} characters of the PR body, so the verify section is cut; move it up`);
  const full = verificationSection(body, Infinity);
  if (!full) return { kind: "markdown", journeys: [], findings: [...findings, "no verify heading (## How to verify), so the checker plans from the diff alone"], notes };
  if (full.length > VERIFY_SECTION_LIMIT) findings.push(`the verify section is ${full.length} characters; the checker reads only the first ${VERIFY_SECTION_LIMIT} and never sees "${full.slice(VERIFY_SECTION_LIMIT, VERIFY_SECTION_LIMIT + 60).trim()}…"`);
  for (const [index, step] of verificationSteps(body).entries()) {
    if (step.negated) notes.push(`API call ${index + 1} ${step.call}: follows a do-not phrase, so the checker reads it as a warning, not a step`);
    else if (step.skipped) findings.push(`API call ${index + 1} ${step.call}: the checker skips it: ${step.skipped}`);
  }
  const kept = withVerificationSteps({ actions: [], expect: [] }, body, ground).actions;
  for (const item of verificationCandidates(body)) {
    const held = kept.find((each) => each.method === item.method && each.path === item.path && JSON.stringify(each.body) === JSON.stringify(item.body));
    if (!held) findings.push(`${item.method} ${item.path}: not a route in this tree, so the checker drops it`);
    else if (item.expectText && !held.expectText) findings.push(`${item.method} ${item.path}: response text "${item.expectText}" is not in the changed source, so the checker checks only the status`);
  }
  const grounded = groundFindings(kept.length ? [{ journey: "change:primary", actions: kept, expect: [] }] : [], ground);
  return { kind: "markdown", journeys: grounded.journeys, findings: [...findings, ...grounded.findings], notes: [...notes, ...grounded.notes] };
}

export function checkSteps(text, ground = { corpus: "", routes: [], screens: [] }) {
  const source = String(text ?? "");
  return source.trim().startsWith("{") ? checkJson(source.trim(), ground) : checkMarkdown(source, ground);
}

export function localGround({ base = "origin/production", cwd = process.cwd() } = {}) {
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\n").filter(Boolean);
  const [fork] = git("merge-base", base, "HEAD");
  const untracked = git("ls-files", "--others", "--exclude-standard");
  const files = [...new Set([...git("diff", "--name-only", fork), ...untracked])];
  const { screens, reach } = quietly(() => changeReach({ files, pages: readFeaturePages(), boardPath: BOARD_PATH, taskPath: TASK_PATH }));
  const read = (file) => { try { return readFileSync(path.join(cwd, file), "utf8"); } catch { return ""; } };
  const routes = [...git("ls-files"), ...untracked];
  return { corpus: groundLib.corpusOf({ text: groundingFiles(files, reach, routes).map(read).join("\n") }), routes, screens };
}

export function describeAction(action) {
  if (action.op === "goto") return `goto ${action.path}`;
  if (action.op === "click") return `click "${action.text}"`;
  if (action.op === "fill") return `fill "${action.label}" with "${action.value}"`;
  if (action.op === "press") return `press ${action.key}`;
  if (action.op === "shot") return `shot ${action.name}`;
  return `${action.method} ${action.path} -> ${action.expectStatus}${action.expectText ? ` with "${action.expectText}"` : ""}${action.auth ? " as agent" : ""}`;
}

const describeExpect = (item) => (item.text ? `text "${item.text}"` : `path ${item.path}`);

function planLines(journeys) {
  return journeys.flatMap((item) => (item.byViewport ? Object.entries(item.byViewport).map(([viewport, lists]) => [`${item.journey} [${viewport}]`, lists]) : [[item.journey, item]]))
    .flatMap(([name, lists]) => [`  ${name}`, ...lists.actions.map((action, index) => `    step ${index + 1} ${describeAction(action)}`), ...lists.expect.map((item, index) => `    expect ${index + 1} ${describeExpect(item)}`)]);
}

export function formatReport({ kind, journeys, findings, notes }) {
  return [
    `${findings.length ? "✗" : "✓"} ${kind}: ${findings.length} problem${findings.length === 1 ? "" : "s"}`,
    ...findings.map((text) => `  ✗ ${text}`),
    ...notes.map((text) => `  · ${text}`),
    journeys.length ? "the checker will drive:" : kind === "plan" ? "the checker drives nothing from this plan" : "no API call here is read word for word",
    ...planLines(journeys),
  ].join("\n");
}

export async function runSteps({ journeys, url, env = {}, viewports = VIEWPORT_NAMES, launch }) {
  const browser = await launch();
  try {
    const shotsRoot = mkdtempSync(path.join(tmpdir(), "check-verify-steps-"));
    const ids = env.CORE_SMOKE_PROJECT_ID ? smokeDriveIds(env) : { projectId: groundLib.SEED_IDS.id, taskId: groundLib.SEED_IDS.task, archivedProjectId: groundLib.SEED_IDS.archived, agentId: groundLib.SEED_IDS.agent };
    const cookies = env.CORE_SMOKE_COOKIE ? cookiesFromHeader(env.CORE_SMOKE_COOKIE, url) : [];
    const run = await drivePlan({ browser, plan: { journeys, actions: [], expect: [], viewports }, base: url, origin: new URL(url).origin, shotsRoot, cookies, ...ids });
    return { shotsRoot, journeys: run.journeys };
  } finally {
    await browser.close();
  }
}

const answer = (ok, error, text) => `${ok ? "ok" : `FAIL ${error}`}${text ? `; answer: ${text}` : ""}`;

export function formatRun({ shotsRoot, journeys }) {
  return [
    ...journeys.flatMap((run) => [
      `${run.viewport ? `${run.viewport} ` : ""}${run.journey}`,
      ...run.steps.map((step, index) => `  step ${index + 1} ${describeAction(step.action)}: ${answer(step.ok, step.error, step.text)}${step.note ? ` (${step.note})` : ""}`),
      ...run.expects.map((item, index) => `  expect ${index + 1} ${describeExpect(item.expect)}: ${answer(item.ok, item.error)}`),
    ]),
    `screenshots: ${shotsRoot}`,
  ].join("\n");
}

export const runPassed = (journeys) => journeys.every((run) => run.steps.every((step) => step.ok) && run.expects.every((item) => item.ok));

export async function main(argv = process.argv.slice(2), print = console.log) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { base: { type: "string", default: "origin/production" }, run: { type: "string" }, env: { type: "string" }, viewport: { type: "string", multiple: true } } });
  if (positionals.length !== 1) { print(USAGE); return 2; }
  const text = readFileSync(positionals[0] === "-" ? 0 : positionals[0], "utf8");
  const checked = checkSteps(text, localGround({ base: values.base }));
  print(formatReport(checked));
  if (!values.run) return checked.findings.length ? 1 : 0;
  if (!checked.journeys.length) { print("nothing to run"); return 1; }
  const { chromium } = await import("playwright");
  const env = values.env ? readSmokeEnv(readFileSync(values.env, "utf8")) : {};
  const result = await runSteps({ journeys: checked.journeys, url: values.run, env, viewports: values.viewport ?? VIEWPORT_NAMES, launch: () => chromium.launch({ headless: true }) });
  print(formatRun(result));
  return checked.findings.length || !runPassed(result.journeys) ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().then((code) => { process.exitCode = code; }, (error) => { console.error(error.message ?? String(error)); process.exitCode = 1; });
}
