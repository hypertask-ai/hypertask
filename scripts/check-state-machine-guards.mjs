import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import parser from "@typescript-eslint/parser";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const BASELINE_FILE = "scripts/state-machine-guards-baseline.json";
const LOCK_HELPER_FILE = "src/lib/redisLock.ts";
const REMINDER_PATH = /reminder/i;
const REMINDER_NOTIFICATION_READS = new Set(["findMany", "findFirst", "findFirstOrThrow", "updateMany", "count"]);

export const RULES = {
  "raw-lock-del": {
    invariant: "a Redis lock is released only by the caller that still owns it, but this deletes the lock key without checking its token, so a slow holder can delete a lock another caller now owns",
    fix: "store a random token when you set the lock and release it with releaseRedisLock(redis, key, token) from @/lib/redisLock",
  },
  "reminder-notification-agent-scope": {
    invariant: "reminder notification queries touch only human inbox rows, but this where clause has no agentId filter, so it also matches agent notifications",
    fix: "add agentId: null to the where clause",
  },
  "task-archive-without-archived-at": {
    invariant: "an archived task always records when it was archived, but this task write sets status \"Archive\" without archivedAt",
    fix: "set archivedAt: new Date() in the same data object",
  },
};

const unwrap = (node) => {
  while (node && ["TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression"].includes(node.type)) node = node.expression;
  return node;
};
const nameOf = (node) => node?.type === "Identifier" ? node.name : node?.type === "Literal" ? String(node.value) : undefined;
const memberName = (node) => node?.type === "MemberExpression" && (!node.computed || node.property.type === "Literal") ? nameOf(node.property) : undefined;
const objectLiteral = (node) => {
  const value = unwrap(node);
  return value?.type === "ObjectExpression" && !value.properties.some((item) => item.type === "SpreadElement") ? value : undefined;
};
const property = (object, name) => object?.properties.find((item) => item.type === "Property" && nameOf(item.key) === name);
const hasLockWord = (text) => text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[^A-Za-z]+/).some((word) => /^locks?$/i.test(word));

function scopesAgent(where) {
  if (property(where, "agentId")) return true;
  const all = unwrap(property(where, "AND")?.value);
  return all?.type === "ArrayExpression" && all.elements.some((item) => property(objectLiteral(item), "agentId"));
}

function setsArchive(data) {
  const status = unwrap(property(data, "status")?.value);
  return nameOf(status) === "Archive" || memberName(status) === "Archive";
}

function ruleFor(call, source, file) {
  const method = memberName(call.callee);
  const model = memberName(unwrap(call.callee.object));
  const [first] = call.arguments;
  if (method === "del" && file !== LOCK_HELPER_FILE && call.arguments.some((arg) => hasLockWord(source.slice(...arg.range)))) return "raw-lock-del";
  if (model === "notification" && REMINDER_NOTIFICATION_READS.has(method) && REMINDER_PATH.test(file)) {
    const where = objectLiteral(property(objectLiteral(first), "where")?.value);
    if (where && !scopesAgent(where)) return "reminder-notification-agent-scope";
  }
  if (model === "task" && (method === "update" || method === "updateMany")) {
    const data = objectLiteral(property(objectLiteral(first), "data")?.value);
    if (data && setsArchive(data) && !property(data, "archivedAt")) return "task-archive-without-archived-at";
  }
  return undefined;
}

function visit(node, onCall) {
  if (!node || typeof node.type !== "string") return;
  if (node.type === "CallExpression" && node.callee.type === "MemberExpression") onCall(node);
  for (const [key, value] of Object.entries(node)) {
    if (key === "parent" || !value || typeof value !== "object") continue;
    if (Array.isArray(value)) value.forEach((item) => visit(item, onCall));
    else visit(value, onCall);
  }
}

export function findViolations(source, file) {
  if (!/\.del\(|\.notification\b|\.task\b/.test(source)) return [];
  const ast = parser.parse(source, { range: true, loc: true, jsx: file.endsWith(".tsx") });
  const findings = [];
  visit(ast, (call) => {
    const rule = ruleFor(call, source, file);
    if (!rule) return;
    const line = call.loc.start.line;
    findings.push({ file, line, rule, message: `${file}:${line}: ${rule}: ${RULES[rule].invariant}. Fix: ${RULES[rule].fix}.` });
  });
  return findings;
}

export function scanTree(dir = root) {
  const listed = spawnSync("git", ["ls-files", "-z", "--", "src"], { cwd: dir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (listed.status !== 0) throw new Error(listed.stderr || "git ls-files failed");
  const files = listed.stdout.split("\0").filter((file) => /\.(?:ts|tsx|mts|cts)$/.test(file) && !file.endsWith(".d.ts"));
  return files.flatMap((file) => {
    try {
      return findViolations(readFileSync(path.join(dir, file), "utf8"), file);
    } catch (error) {
      throw new Error(`${file}: could not parse for state machine guards: ${error.message}`);
    }
  });
}

const countsOf = (findings) => findings.reduce((counts, { file, rule }) => {
  counts[file] ??= {};
  counts[file][rule] = (counts[file][rule] ?? 0) + 1;
  return counts;
}, {});

export function compareToBaseline(findings, baseline) {
  const counts = countsOf(findings);
  const failures = findings.filter(({ file, rule }) => counts[file][rule] > (baseline[file]?.[rule] ?? 0));
  const stale = Object.entries(baseline).flatMap(([file, rules]) => Object.entries(rules)
    .filter(([rule, allowed]) => (counts[file]?.[rule] ?? 0) < allowed)
    .map(([rule, allowed]) => ({ file, rule, allowed, found: counts[file]?.[rule] ?? 0 })));
  return { failures, stale };
}

export function baselineGrowth(before, after) {
  if (!before) return [];
  return Object.entries(after).flatMap(([file, rules]) => Object.entries(rules)
    .filter(([rule, allowed]) => allowed > (before[file]?.[rule] ?? 0))
    .map(([rule, allowed]) => ({ file, rule, before: before[file]?.[rule] ?? 0, after: allowed })));
}

function baselineAt(revision) {
  const shown = spawnSync("git", ["show", `${revision}:${BASELINE_FILE}`], { cwd: root, encoding: "utf8" });
  return shown.status === 0 ? JSON.parse(shown.stdout) : null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const baseline = JSON.parse(readFileSync(path.join(root, BASELINE_FILE), "utf8"));
  const { failures, stale } = compareToBaseline(scanTree(), baseline);
  const growth = process.argv[2] ? baselineGrowth(baselineAt(process.argv[2]), baseline) : [];
  for (const entry of stale) {
    console.log(`${BASELINE_FILE}: ${entry.file} now has ${entry.found} ${entry.rule} finding(s) but the baseline allows ${entry.allowed}. Lower the entry so the bug cannot come back.`);
  }
  for (const entry of growth) {
    console.error(`${BASELINE_FILE}: ${entry.file} ${entry.rule} grew from ${entry.before} to ${entry.after}. The baseline only shrinks; fix the code instead.`);
  }
  for (const finding of failures) console.error(finding.message);
  if (failures.length || growth.length) {
    console.error(`${failures.length} state machine guard violation(s) above the baseline in ${BASELINE_FILE}.`);
    process.exitCode = 1;
  } else {
    console.log("state machine guards ok");
  }
}
