#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const FIX = "An agent owner id is not a person id: guard the loop with `if (assignee.agentId)` and only take `assignee.userId` as a person in the branch that stays.";

const ARRAY = String.raw`[\w$.]*assignees?(?![\w$])[\w$.]*`;
const ITERATIONS = [
  new RegExp(String.raw`for\s*\(\s*(?:const|let|var)\s+(\w+)\s+of\s+${ARRAY}\s*\)\s*\{([^}]{0,400})\}`, "gi"),
  new RegExp(String.raw`for\s*\(\s*(?:let|var)\s+(\w+)\s*=\s*0\s*;\s*\1\s*<\s*${ARRAY}\.length\s*;[^)]*\)\s*\{([^}]{0,400})\}`, "gi"),
  new RegExp(String.raw`${ARRAY}\.(?:forEach|map|filter|flatMap)\s*\(\s*\(?\s*(\w+)[^)]*\)?\s*=>\s*([^;]{0,400})`, "gi"),
];

const root = join(import.meta.dirname, "..");
const git = (args, dir) => execFileSync("git", args, { cwd: dir, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
const forkOf = (base, head, dir) => spawnSync("git", ["merge-base", base || "origin/production", head || "HEAD"], { cwd: dir, encoding: "utf8" }).stdout?.trim() || base || "HEAD";

export function violationsIn(path, text) {
  return ITERATIONS.flatMap((pattern, index) => [...text.matchAll(pattern)].flatMap(([, variable, body]) => {
    const reads = new RegExp(index === 1 ? String.raw`\[\s*${variable}\s*\]\.userId\b` : String.raw`\b${variable}\.userId\b`);
    if (!reads.test(body) || /\bagentId\b/.test(body)) return [];
    return [{ path, variable, text: body.replace(/\s+/g, " ").slice(0, 160) }];
  }));
}

export function newViolations(path, baseText, headText) {
  const remaining = new Map();
  for (const { text } of baseText === null ? [] : violationsIn(path, baseText)) remaining.set(text, (remaining.get(text) ?? 0) + 1);
  return violationsIn(path, headText).filter(({ text }) => {
    const count = remaining.get(text) ?? 0;
    remaining.set(text, count - 1);
    return count <= 0;
  });
}

export function changedSources(fork, head, dir = root) {
  const fields = git(["diff", "--name-status", "-z", "--diff-filter=AM", fork, ...(head ? [head] : []), "--", "src"], dir).split("\0").slice(0, -1);
  return fields.flatMap((field, index) => (index % 2 === 1 && /\.tsx?$/.test(field)
    ? [{ file: field, baseFile: fields[index - 1] === "A" ? null : field }]
    : []));
}

export function check(base, head, dir = root) {
  const fork = forkOf(base, head, dir);
  return changedSources(fork, head, dir).flatMap(({ file, baseFile }) => {
    const baseText = baseFile === null ? null : git(["show", `${fork}:${baseFile}`], dir);
    const headText = head ? git(["show", `${head}:${file}`], dir) : readFileSync(join(dir, file), "utf8");
    return newViolations(file, baseText, headText).map((hit) => `${hit.path} reads ${hit.variable}.userId as a person inside an assignees loop. ${FIX} Line: ${hit.text}`);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const found = check(process.argv[2], process.argv[3]);
  if (found.length) { console.error(found.join("\n")); process.exitCode = 1; }
}
