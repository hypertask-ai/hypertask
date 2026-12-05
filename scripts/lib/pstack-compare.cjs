const { createHash } = require("node:crypto");
const { LOADING_NOTE } = require("./pstack-loading.cjs");

const HEX40 = /^[0-9a-f]{40}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const RUN_URL = /^https:\/\/github\.com\/[^/]+\/[^/]+\/actions\/runs\/[0-9]+\/attempts\/[0-9]+$/;
const PASS_VERDICTS = ["PASS", "PASS+NOTES"];
const BASE_REDRIVE_LIMIT = 4;

function sha256(text) {
  return createHash("sha256").update(String(text)).digest("hex");
}

function firstFailure(steps, expects) {
  for (const [index, step] of steps.entries()) if (step?.ok !== true) return index;
  for (const [index, expect] of expects.entries()) if (expect?.ok !== true) return steps.length + index;
  return -1;
}

function plannedActions(run, plan) {
  if (Array.isArray(plan?.actions) && plan.actions.length) return plan.actions;
  const steps = Array.isArray(run?.steps) ? run.steps : [];
  const actions = steps.map((step) => step?.action);
  return actions.length && actions.every((action) => action && typeof action === "object") ? actions : null;
}

function apiOnlyRun(run, plan) {
  if (run?.apiOnly === true) return true;
  const actions = plannedActions(run, plan);
  return actions ? actions.every((action) => action.op === "api") : false;
}

function judgedVerdict(run) {
  const field = run?.judged && typeof run.judged === "object" ? run.judged.verdict : run?.judged;
  return String(field ?? "").trim().toUpperCase();
}

function loadingOnly(run) {
  const entries = [...(Array.isArray(run?.steps) ? run.steps : []), ...(Array.isArray(run?.expects) ? run.expects : [])];
  const failed = entries.filter((entry) => entry?.ok !== true);
  return failed.length > 0 && failed.every((entry) => String(entry?.note ?? "").includes(LOADING_NOTE));
}

function strayTraffic(run) {
  const navigations = Array.isArray(run?.navigations) ? run.navigations : [];
  return navigations.some((item) => !(Number(item?.status) >= 200 && Number(item?.status) < 400)) || (Array.isArray(run?.offOrigin) && run.offOrigin.length > 0);
}

function classifyRun(run, plan) {
  if (!run || run.preview === "down") return { state: "unavailable", failIndex: -1 };
  const steps = Array.isArray(run.steps) ? run.steps : null;
  const expects = Array.isArray(run.expects) ? run.expects : null;
  if (!steps || !expects) return { state: "unavailable", failIndex: -1 };
  const index = firstFailure(steps, expects);
  const tail = steps.length + expects.length;
  if (index >= 0) return loadingOnly(run) ? { state: "unjudged", failIndex: -1, loading: true } : { state: "failed", failIndex: index };
  if (strayTraffic(run)) return { state: "failed", failIndex: tail };
  if (!apiOnlyRun(run, plan) && !(Array.isArray(run.navigations) && run.navigations.length)) return { state: "failed", failIndex: tail };
  const judged = judgedVerdict(run);
  if (judged === "UNEVALUATED") return { state: "unjudged", failIndex: -1 };
  if (judged && !PASS_VERDICTS.includes(judged)) return { state: "failed", failIndex: tail };
  return { state: "ok", failIndex: -1 };
}

function screenNote(run) {
  const screen = run?.errorScreen;
  if (!screen || typeof screen !== "object") return "";
  const route = String(screen.route ?? "");
  const where = route ? ` on ${route}` : "";
  if (screen.changed === true) return `, with an error screen${where} this change touches`;
  if (screen.changed === false) return `, with an error screen${where} this change does not touch`;
  return `, with an error screen${where}`;
}

function compact(value, limit = 160) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  if (text.length <= limit) return text;
  return `${text.slice(0, Math.max(0, limit - 3)).trimEnd()}...`;
}

function actionLabel(action) {
  if (!action || typeof action !== "object") return "";
  const op = String(action.op ?? "");
  const value = op === "click" ? action.text : op === "fill" ? action.label : op === "goto" ? action.path : op === "press" ? action.key : op === "api" ? `${action.method ?? ""} ${action.path ?? ""}` : action.name;
  const name = compact(value, 60);
  if (!name) return op;
  return `${op} ${op === "click" || op === "fill" ? `"${name}"` : name}`;
}

function expectLabel(expect) {
  if (!expect || typeof expect !== "object") return "";
  if (expect.text) return `see "${compact(expect.text, 60)}"`;
  if (expect.path) return `see ${compact(expect.path, 60)}`;
  return "";
}

function joinDetail(label, error) {
  return [label, compact(error, 120)].filter(Boolean).join(": ");
}

function tailDetail(run) {
  const first = Array.isArray(run?.offOrigin) ? run.offOrigin[0] : null;
  const blocked = typeof first === "string" ? { url: first } : first;
  if (blocked?.url) return `off-origin ${String(blocked.kind ?? "request")} ${blocked.url}`;
  const navigations = Array.isArray(run?.navigations) ? run.navigations : [];
  const bad = navigations.find((item) => !(Number(item?.status) >= 200 && Number(item?.status) < 400));
  if (bad) return `navigation HTTP ${Number(bad.status)} on ${bad.url}`;
  if (!navigations.length && !apiOnlyRun(run, null)) return "no page navigation recorded";
  return "";
}

function loadingEntry(entry) {
  return String(entry?.note ?? "").includes(LOADING_NOTE) || String(entry?.error ?? "").includes(LOADING_NOTE);
}

function failureDetail(run, failIndex) {
  const steps = Array.isArray(run?.steps) ? run.steps : [];
  const expects = Array.isArray(run?.expects) ? run.expects : [];
  if (failIndex < steps.length) return loadingEntry(steps[failIndex]) ? "" : joinDetail(actionLabel(steps[failIndex]?.action), steps[failIndex]?.error);
  const expectIndex = failIndex - steps.length;
  if (expectIndex < expects.length) return loadingEntry(expects[expectIndex]) ? "" : joinDetail(expectLabel(expects[expectIndex]?.expect), expects[expectIndex]?.error);
  return tailDetail(run);
}

function judgedReason(run) {
  const saved = typeof run?.judgedNote === "string" ? run.judgedNote : "";
  const nested = run?.judged && typeof run.judged === "object" ? run.judged.notes : "";
  return compact(saved || nested || "");
}

function failureNote(run, failIndex) {
  const stepsPassed = (run?.steps ?? []).every((step) => step?.ok === true) && (run?.expects ?? []).every((expect) => expect?.ok === true);
  const judged = judgedVerdict(run);
  const judgedFail = judged !== "" && judged !== "UNEVALUATED" && !PASS_VERDICTS.includes(judged);
  const judgeOnly = stepsPassed && judgedFail;
  const note = judgeOnly ? "the judge failed it" : `failed at step ${failIndex + 1}`;
  const detail = compact(judgeOnly ? judgedReason(run) : failureDetail(run, failIndex), Math.max(40, 160 - note.length - 3));
  return `${detail ? `${note} (${detail})` : note}${screenNote(run)}`;
}

function entryOutcomes(run) {
  return [...run.steps, ...run.expects].map((entry) => entry?.ok === true);
}

function reproAgainstBase(head, base) {
  if (!Array.isArray(base?.steps) || !Array.isArray(base?.expects) || base.preview === "down") return { outcome: "unknown" };
  const withChange = entryOutcomes(head);
  const without = entryOutcomes(base);
  if (withChange.length !== without.length) return { outcome: "unknown" };
  const broken = withChange.findIndex((ok, index) => !ok && without[index]);
  if (broken >= 0) return { outcome: "broken", step: broken };
  const step = withChange.findIndex((ok) => !ok);
  const target = withChange.findIndex((ok, index) => ok && !without[index]);
  if (step < 0 || target < 0 || (strayTraffic(head) && !strayTraffic(base))) return { outcome: "unknown" };
  return { outcome: "shared", target, step };
}

function areaOf(journey) {
  const value = String(journey ?? "");
  return value.startsWith("area:") ? value.slice(5) : "";
}

function decideHeadOnly({ journeys, redFeatures = [], bugfix = false, bugfixUnevaluated = "", bugfixProved = false, baseRedriveLimit = BASE_REDRIVE_LIMIT } = {}) {
  const list = (Array.isArray(journeys) ? journeys : []).map((item) => ({
    journey: String(item?.journey ?? ""),
    viewport: typeof item?.viewport === "string" ? item.viewport : "",
    head: classifyRun(item?.head, item?.plan),
    base: classifyRun(item?.base, item?.plan),
    hasBase: item?.base != null,
    run: item?.head ?? null,
    baseRun: item?.base ?? null,
  }));
  if (!list.length) return { verdict: "FAIL", notes: "no journey was planned" };
  const red = new Set((Array.isArray(redFeatures) ? redFeatures : []).map(String));
  const limit = Number.isInteger(baseRedriveLimit) && baseRedriveLimit >= 0 ? baseRedriveLimit : BASE_REDRIVE_LIMIT;
  const baseChecked = new Set();
  const problems = [];
  const notes = [];
  const unjudged = [];
  const unrun = [];
  const loading = [];
  const label = (item) => (item.viewport ? `${item.journey} [${item.viewport}]` : item.journey);
  for (const item of list) {
    const where = label(item);
    const area = areaOf(item.journey);
    if (item.head.state === "unavailable") unrun.push(`${where}: the run did not finish`);
    else if (item.head.state === "unjudged") (item.head.loading ? loading : unjudged).push(where);
    else if (item.head.state === "ok") continue;
    else if (bugfix && item.journey === "change:repro") {
      const compared = reproAgainstBase(item.run, item.baseRun);
      if (compared.outcome === "shared") unrun.push(`${where}: the fix turns step ${compared.target + 1} green, but step ${compared.step + 1} fails with and without the change, so it could not be evaluated`);
      else if (compared.outcome === "broken") problems.push(`${where}: step ${compared.step + 1} fails only with the change`);
      else problems.push(`${where}: ${failureNote(item.run, item.head.failIndex)}`);
    } else if (red.has(area)) notes.push(`${where} is already red on production, so the nightly live pass owns it`);
    else if (area && item.hasBase && (baseChecked.has(item.journey) || baseChecked.size < limit)) {
      baseChecked.add(item.journey);
      if (item.base.state === "failed") notes.push(`${where} also fails on production`);
      else problems.push(`${where}: ${failureNote(item.run, item.head.failIndex)}`);
    } else problems.push(`${where}: ${failureNote(item.run, item.head.failIndex)}`);
  }
  if (bugfix && !list.some((item) => item.journey === "change:repro")) {
    if (bugfixProved) notes.push("the bug fix has no user path, and repro-first shows a changed test failing on the old code");
    else if (bugfixUnevaluated) unrun.push(`the bug fix has no repro journey: ${bugfixUnevaluated}`.slice(0, 240));
    else problems.push("the bug fix has no repro journey");
  }
  const notesOut = [...new Set([...unrun, ...unjudged.map((journey) => `${journey}: the judge model did not answer`), ...loading.map((journey) => `${journey}: ${LOADING_NOTE} ran past the wait, so the run could not be judged`)])];
  const verdict = problems.length ? "FAIL" : notesOut.length ? "UNEVALUATED" : notes.length ? "PASS+NOTES" : "PASS";
  return { verdict, notes: [...problems, ...notesOut, ...notes].join(" ").replace(/\s+/g, " ").trim().slice(0, 480) };
}

function buildMarker({ run, attempt = 1, head, tree, base } = {}) {
  const values = { run: String(run ?? ""), attempt: String(attempt ?? ""), head: String(head ?? ""), tree: String(tree ?? ""), base: String(base ?? "") };
  if (!/^[0-9]+$/.test(values.run) || !/^[0-9]+$/.test(values.attempt)) throw new Error("run is not a run id");
  for (const key of ["head", "tree", "base"]) if (!HEX40.test(values[key])) throw new Error(`${key} is not a sha`);
  return `<!-- pstack-verifier run ${values.run} attempt ${values.attempt} head ${values.head} tree ${values.tree} base ${values.base} -->`;
}

function parseMarker(text) {
  const match = /<!--\s*pstack-verifier run (\d+) attempt (\d+) head ([0-9a-f]{40}) tree ([0-9a-f]{40}) base ([0-9a-f]{40})\s*-->/.exec(String(text ?? ""));
  if (!match) return null;
  return { run: match[1], attempt: match[2], head: match[3], tree: match[4], base: match[5] };
}

function isPass(verdict) {
  return PASS_VERDICTS.includes(String(verdict ?? "").trim().toUpperCase());
}

function reusableVerdict({ comments, artifact, status, current, logins, repo } = {}) {
  const allowed = new Set((Array.isArray(logins) ? logins : []).map((login) => String(login)));
  const marker = (Array.isArray(comments) ? comments : [])
    .map((comment) => ({ login: String(comment?.user?.login ?? ""), marker: parseMarker(comment?.body) }))
    .filter((item) => item.marker && allowed.has(item.login))
    .find((item) => artifact && item.marker.run === String(artifact.run) && item.marker.head === String(artifact.head));
  if (!marker) return { reuse: false, reason: "no matching marker" };
  if (!artifact || typeof artifact !== "object") return { reuse: false, reason: "the earlier verdict is unavailable" };
  if (!isPass(artifact.verdict)) return { reuse: false, reason: "the earlier verdict is not a pass" };
  if (!HEX40.test(String(current?.baseSha)) || !HEX40.test(String(current?.tree))) return { reuse: false, reason: "the current trees are unknown" };
  if (artifact.baseSha !== current.baseSha) return { reuse: false, reason: "the base differs" };
  if (artifact.tree !== current.tree) return { reuse: false, reason: "the head tree differs" };
  if (artifact.patchId !== current.patchId) return { reuse: false, reason: "the patch id differs" };
  if (artifact.diffSha256 !== current.diffSha256 || !HEX64.test(String(current.diffSha256))) return { reuse: false, reason: "the diff differs" };
  if (!status || status.state !== "success") return { reuse: false, reason: "the earlier status is not a success" };
  const target = String(status.target_url ?? "");
  if (!RUN_URL.test(target)) return { reuse: false, reason: "the earlier status has no run" };
  if (!target.includes(`/${repo}/actions/runs/${artifact.run}/attempts/${artifact.attempt}`)) return { reuse: false, reason: "the earlier status belongs to another run" };
  return { reuse: true, verdict: String(artifact.verdict).toUpperCase(), run: String(artifact.run), notes: `reused: same trees and base as run ${artifact.run}` };
}

function baseMoved({ item, plan } = {}) {
  if (!item || !plan) return { moved: false };
  if (String(item.head?.sha ?? "") !== String(plan.sha ?? "")) return { moved: true, part: "head" };
  if (String(item.base?.sha ?? "") !== String(plan.baseSha ?? "")) return { moved: true, part: "base" };
  return { moved: false };
}

function summaryMarkers({ comments, logins } = {}) {
  const allowed = new Set((Array.isArray(logins) ? logins : []).map((login) => String(login)));
  return (Array.isArray(comments) ? comments : [])
    .filter((comment) => allowed.has(String(comment?.user?.login ?? "")))
    .map((comment) => parseMarker(comment?.body))
    .filter(Boolean);
}

module.exports = {
  BASE_REDRIVE_LIMIT,
  areaOf,
  baseMoved,
  buildMarker,
  classifyRun,
  decideHeadOnly,
  isPass,
  loadingOnly,
  parseMarker,
  reusableVerdict,
  sha256,
  summaryMarkers,
};
