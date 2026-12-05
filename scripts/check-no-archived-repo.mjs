#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const ARCHIVED_REPO = /(?:hypertask-ai|valentinyeo)\/hypertasks(?![a-z0-9_-])/i;

export const FIX = "Use `hypertask-ai/hypertask` instead of the archived `hypertask-ai/hypertasks`: point the remote, clone URL or manifest entry at the live repository.";

export const EXEMPTIONS = [
  { pattern: /\.md$/, reason: "Markdown documents exist to name the ban" },
  { pattern: /^tests\//, reason: "Tests keep the archived remote and link as negative fixtures" },
  { pattern: /^scripts\/check-no-archived-repo\.mjs$/, reason: "The gate states the repository it rejects" },
];

const BINARY = /\.(?:png|jpe?g|gif|webp|avif|heic|ico|pdf|zip|gz|tgz|woff2?|ttf|otf|mp4|webm|mp3|wav|wasm)$/i;

const root = join(import.meta.dirname, "..");

export function trackedFiles(dir = root) {
  const listed = execFileSync("git", ["ls-files", "-z"], { cwd: dir, encoding: "utf8", maxBuffer: 512 * 1024 * 1024 });
  return listed.split("\0").filter(Boolean).filter((path) => {
    const entry = lstatSync(join(dir, path), { throwIfNoEntry: false });
    return Boolean(entry?.isFile());
  });
}

export function referencesIn(path, text) {
  const found = [];
  text.split(/\r?\n/).forEach((line, index) => {
    const match = ARCHIVED_REPO.exec(line);
    if (match) found.push({ path, line: index + 1, reference: match[0], text: line.trim() });
  });
  return found;
}

export function problems(files, read) {
  const found = [];
  for (const path of files) {
    if (BINARY.test(path)) continue;
    if (EXEMPTIONS.some((exemption) => exemption.pattern.test(path))) continue;
    for (const hit of referencesIn(path, read(path))) {
      found.push(`${hit.path}:${hit.line} names the archived repository ${hit.reference}. ${FIX} Line: ${hit.text.slice(0, 160)}`);
    }
  }
  return found;
}

export function check(dir = root) {
  return problems(trackedFiles(dir), (path) => readFileSync(join(dir, path), "utf8"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const found = check();
  if (found.length) {
    console.error(found.join("\n"));
    process.exitCode = 1;
  }
}
