#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const DECISIONS_FILE = ".claude/reference/settled-decisions.json";
const REPO_ROOT = join(import.meta.dirname, "..");
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const text = (value) => (typeof value === "string" ? value : "");

export function loadSettledDecisions(root = REPO_ROOT) {
  return JSON.parse(readFileSync(join(root, DECISIONS_FILE), "utf8"));
}

export function validateSettledDecisions(root = REPO_ROOT) {
  let data;
  try {
    data = loadSettledDecisions(root);
  } catch (error) {
    return [`${DECISIONS_FILE}: ${error.message}`];
  }
  if (data?.version !== 1) return [`${DECISIONS_FILE}: "version" must be 1.`];
  const decisions = Array.isArray(data.decisions) ? data.decisions : [];
  if (!decisions.length) return [`${DECISIONS_FILE}: "decisions" is empty.`];
  const found = [];
  const ids = new Set();
  for (const decision of decisions) {
    const id = text(decision?.id);
    const label = id || "(no id)";
    if (!ID.test(id)) found.push(`${label}: id must be kebab-case.`);
    else if (ids.has(id)) found.push(`${label}: id is listed twice.`);
    ids.add(id);
    if (!DATE.test(text(decision?.decidedDate))) found.push(`${label}: decidedDate must be YYYY-MM-DD.`);
    if (!text(decision?.decision).trim()) found.push(`${label}: decision is empty.`);
    const evidence = Array.isArray(decision?.liveEvidence) ? decision.liveEvidence : [];
    if (!evidence.length) found.push(`${label}: liveEvidence is empty.`);
    for (const path of evidence) {
      if (!existsSync(join(root, text(path)))) found.push(`${label}: liveEvidence ${path} is not on disk.`);
    }
    const patterns = Array.isArray(decision?.reaskPatterns) ? decision.reaskPatterns : [];
    if (!patterns.length) found.push(`${label}: reaskPatterns is empty.`);
    for (const source of patterns) {
      try {
        new RegExp(text(source), "i");
      } catch (error) {
        found.push(`${label}: reaskPattern ${source} does not compile (${error.message}).`);
      }
    }
  }
  return found;
}

export function findSettledQuestionViolations(body, decisions) {
  const violations = [];
  for (const decision of decisions ?? []) {
    const hit = (decision.reaskPatterns ?? []).find((source) => new RegExp(source, "i").test(text(body)));
    if (!hit) continue;
    violations.push({
      id: decision.id,
      decidedDate: decision.decidedDate,
      decision: decision.decision,
      liveEvidence: decision.liveEvidence ?? [],
      pattern: hit,
    });
  }
  return violations;
}

function describe(violation) {
  return [
    `Settled decision already made: ${violation.id}`,
    `Decided: ${violation.decidedDate}`,
    `Decision: ${violation.decision}`,
    `Live evidence: ${violation.liveEvidence.join(", ")}`,
    "Do not re-ask Valentin. Ask only a question this evidence does not settle.",
  ].join("\n");
}

function main([flag, value]) {
  if (flag === "--check-text" || flag === "--check-stdin") {
    const body = flag === "--check-stdin" ? readFileSync(0, "utf8") : text(value);
    let decisions;
    try {
      decisions = loadSettledDecisions().decisions ?? [];
    } catch (error) {
      console.error(error.message);
      return 1;
    }
    const violations = findSettledQuestionViolations(body, decisions);
    if (!violations.length) return 0;
    console.error(violations.map(describe).join("\n\n"));
    return 5;
  }
  const problems = validateSettledDecisions();
  if (!problems.length) return 0;
  console.error(problems.join("\n"));
  return 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
