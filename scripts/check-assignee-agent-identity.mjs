#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const ASSIGNEE_LOOP = /for\s*\(\s*const\s+(\w+)\s+of\s+[^)]*assignees?[^)]*\)\s*\{([^}]{0,400})\}/gi;

export const FIX = "An agent owner id is not a person id: guard the loop with `if (assignee.agentId)` and only take `assignee.userId` as a person in the branch that stays.";

const root = join(import.meta.dirname, "..");

export function sourceFiles(dir = root) {
  return execFileSync("git", ["ls-files", "-z", "src"], { cwd: dir, encoding: "utf8", maxBuffer: 512 * 1024 * 1024 }).split("\0").filter((path) => /\.tsx?$/.test(path));
}

export function violationsIn(path, text) {
  return [...text.matchAll(ASSIGNEE_LOOP)].flatMap((match) => {
    const [, variable, body] = match;
    const readsPerson = new RegExp(`\\b${variable}\\.userId\\b`);
    const guardsAgent = new RegExp(`\\b${variable}\\.agentId\\b`);
    if (!readsPerson.test(body) || guardsAgent.test(body)) return [];
    return [{ path, variable, text: match[0].replace(/\s+/g, " ").slice(0, 160) }];
  });
}

export function problems(files, read) {
  return files.flatMap((path) => violationsIn(path, read(path))
    .map((hit) => `${hit.path} reads ${hit.variable}.userId as a person inside an assignees loop. ${FIX} Line: ${hit.text}`));
}

export function check(dir = root) {
  return problems(sourceFiles(dir), (path) => readFileSync(join(dir, path), "utf8"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const found = check();
  if (found.length) {
    console.error(found.join("\n"));
    process.exitCode = 1;
  }
}
