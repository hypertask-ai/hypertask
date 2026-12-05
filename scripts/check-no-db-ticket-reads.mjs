#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const DB_TICKET_READ = /\bpsql\b|prisma\.(?:task|comment)\.(?:find|count|groupBy|aggregate)|FROM\s+["']?(?:Task|Comment)["']?/i;

export const FIX = "Read tickets through the `hypertask` CLI and write through `vcc`: an agent script never opens the database, because task and comment rows reach an agent only through the board api.";

export const EXEMPTIONS = [
  { pattern: /\.(?:md|txt|json|service|timer)$/, reason: "Docs, notes and config name the ban" },
  { pattern: /\.test\.|test_|fixtures\//, reason: "Tests and fixtures keep a failing read as a negative case" },
];

const root = join(import.meta.dirname, "..");

export function agentFiles(dir = root) {
  return execFileSync("git", ["ls-files", "-z", ".claude"], { cwd: dir, encoding: "utf8", maxBuffer: 512 * 1024 * 1024 }).split("\0").filter(Boolean);
}

export function referencesIn(path, text) {
  return text.split(/\r?\n/).flatMap((line, index) => (DB_TICKET_READ.test(line) ? [{ path, line: index + 1, text: line.trim() }] : []));
}

export function problems(files, read) {
  const found = [];
  for (const path of files) {
    if (EXEMPTIONS.some((exemption) => exemption.pattern.test(path))) continue;
    for (const hit of referencesIn(path, read(path))) {
      found.push(`${hit.path}:${hit.line} reads tickets through the database. ${FIX} Line: ${hit.text.slice(0, 160)}`);
    }
  }
  return found;
}

export function check(dir = root) {
  return problems(agentFiles(dir), (path) => readFileSync(join(dir, path), "utf8"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const found = check();
  if (found.length) {
    console.error(found.join("\n"));
    process.exitCode = 1;
  }
}
