const fs = require("node:fs");
const { join } = require("node:path");

const NOTHING_YET = "nothing yet";
const RULES_HEADING = "## Always";
const TABLE_FILE = ".claude/reference/rule-checks.md";
const REPO_ROOT = join(__dirname, "..", "..");

function sectionLines(markdown, heading) {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === heading);
  if (start === -1) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^#{2,3} /.test(line));
  return end === -1 ? rest : rest.slice(0, end);
}

function alwaysRules(markdown) {
  const lines = sectionLines(markdown, RULES_HEADING);
  if (!lines) return [];
  return lines
    .filter((line) => line.startsWith("- "))
    .map((line) => line.slice(2).trim());
}

function cells(line) {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
}

function ruleChecks(markdown) {
  return markdown
    .split(/^## /m)[0]
    .split(/\r?\n/)
    .filter((line) => line.trim().startsWith("|"))
    .map(cells)
    .filter((row) => !row.every((cell) => /^:?-+:?$/.test(cell)))
    .filter((row) => row[0] !== "Rule")
    .map((row) => ({ rule: row[0], check: row[1] ?? "" }));
}

function checkPaths(check) {
  return [...check.matchAll(/`([^`]+)`/g)].map((match) => match[1]);
}

function problems(rulesMarkdown, tableMarkdown, exists = (path) => fs.existsSync(join(REPO_ROOT, path))) {
  const found = [];
  const rules = alwaysRules(rulesMarkdown);
  if (rules.length === 0) found.push(`AGENTS.md has no "${RULES_HEADING}" list.`);
  if (!rulesMarkdown.includes(TABLE_FILE)) found.push(`AGENTS.md does not link ${TABLE_FILE}.`);

  const rows = ruleChecks(tableMarkdown);
  if (rows.length === 0) found.push(`${TABLE_FILE} has no rule table.`);

  const checks = new Map();
  for (const row of rows) {
    if (!row.rule) {
      found.push("A rule table row has no rule.");
      continue;
    }
    if (checks.has(row.rule)) found.push(`Rule listed twice in the table: ${row.rule}`);
    checks.set(row.rule, row.check);
  }

  for (const rule of rules) {
    if (!checks.has(rule)) found.push(`Rule has no table row: ${rule}`);
  }
  for (const rule of checks.keys()) {
    if (!rules.includes(rule)) found.push(`Table row names no Always rule: ${rule}`);
  }

  for (const [rule, check] of checks) {
    if (check === NOTHING_YET) continue;
    const paths = checkPaths(check);
    if (paths.length === 0) {
      found.push(`Rule row names no check file and does not say "${NOTHING_YET}": ${rule}`);
      continue;
    }
    for (const path of paths) {
      if (!exists(path)) found.push(`Rule row names a check file that does not exist (${path}): ${rule}`);
    }
  }
  return found;
}

function codebaseGates(markdown) {
  const lines = sectionLines(markdown, "## Codebase and CI gates") ?? [];
  const start = lines.findIndex((line) => cells(line).join("|") === "Constraint|Gate file|Check or ESLint rule");
  if (start === -1) return [];
  const separator = cells(lines[start + 1] ?? "");
  if (separator.length !== 3 || !separator.every((cell) => /^:?-+:?$/.test(cell))) return [];
  return lines.slice(start + 2)
    .filter((line) => line.trim().startsWith("|"))
    .map(cells)
    .map(([constraint, gate = "", check = ""]) => ({ constraint, gate, check }));
}

function registeredRuleIds() {
  const config = fs.readFileSync(join(REPO_ROOT, "eslint.config.mjs"), "utf8");
  const ids = new Set();
  for (const [, binding, file] of config.matchAll(/import\s*\{\s*(\w+)\s*\}\s*from\s*["']\.\/(eslint-local-rules\/[^"']+\.mjs)["']/g)) {
    if (!new RegExp(`\\b${binding}\\b`).test(config.slice(config.indexOf("export default")))) continue;
    const source = fs.readFileSync(join(REPO_ROOT, file), "utf8");
    const plugins = new Map([...source.matchAll(/(?:^|[,{])\s*["']?([a-z0-9-]+)["']?\s*:\s*(\w+Plugin)\b/gm)].map(([, prefix, name]) => [name, prefix]));
    const blocks = [...source.matchAll(/export const (\w+Plugin)\s*=\s*\{[\s\S]*?\brules:\s*\{([^}]+)\}/g)]
      .map(([, name, rules]) => [plugins.get(name), rules]);
    for (const [, prefix, rules] of source.matchAll(/\bplugins:\s*\{\s*["']?([a-z0-9-]+)["']?\s*:\s*\{[\s\S]*?\brules:\s*\{([^}]+)\}/g)) blocks.push([prefix, rules]);
    for (const [prefix, rules] of blocks) {
      if (!prefix) continue;
      for (const [, key] of rules.matchAll(/(?:^|,)\s*["']?([a-z0-9-]+)["']?\s*:/g)) ids.add(`${prefix}/${key}`);
    }
  }
  return ids;
}

function gateProblems(tableMarkdown, { exists = (file) => fs.existsSync(join(REPO_ROOT, file)), knownRuleIds = registeredRuleIds() } = {}) {
  const rows = codebaseGates(tableMarkdown);
  if (rows.length === 0) return [`${TABLE_FILE} has no Codebase and CI gates table rows.`];
  const found = [];
  for (const { constraint, gate, check } of rows) {
    if (!constraint) found.push("A codebase gate row has no constraint.");
    const paths = checkPaths(gate);
    const checks = checkPaths(check);
    if (paths.length === 0) found.push(`No gate file: ${constraint}`);
    if (checks.length === 0) found.push(`No check or ESLint rule: ${constraint}`);
    for (const file of paths) {
      if (!exists(file)) found.push(`Missing gate file (${file}): ${constraint}`);
    }
    for (const token of checks) {
      if (/^(?:\.github|scripts|tests|src|e2e|eslint-local-rules)\//.test(token) || /\.(?:cjs|mjs|js|ts|yml|sh)$/.test(token)) {
        if (!exists(token)) found.push(`Missing check file (${token}): ${constraint}`);
      } else if (!/^[a-z0-9-]+\/[a-z0-9-]+$/.test(token) || !knownRuleIds.has(token)) {
        found.push(`Unknown ESLint rule ID (${token}): ${constraint}`);
      }
    }
  }
  return found;
}

module.exports = { alwaysRules, ruleChecks, checkPaths, problems, codebaseGates, gateProblems, NOTHING_YET, RULES_HEADING, TABLE_FILE };
