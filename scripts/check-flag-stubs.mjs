import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { newUnkeyedFlagStubFindings } from "../eslint-local-rules/flag-stubs.mjs";

function git(args) {
  const result = spawnSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr || `git ${args[0]} failed`);
  return result.stdout;
}

export function changedTests(fork, head) {
  const revisions = head ? [fork, head] : [fork];
  const fields = git(["diff", "--name-status", "-z", "-M", "--diff-filter=AMR", ...revisions, "--", "tests"]).split("\0");
  const changed = [];
  for (let index = 0; index < fields.length - 1;) {
    const status = fields[index++];
    const from = status.startsWith("R") ? fields[index++] : undefined;
    const file = fields[index++];
    if (/\.[cm]?[jt]sx?$/.test(file)) changed.push({ file, baseFile: status.startsWith("A") ? null : from ?? file });
  }
  return changed;
}

export function checkFlagStubs(base, head) {
  const fork = git(["merge-base", base, head || "HEAD"]).trim();
  let failures = 0;
  for (const { file, baseFile } of changedTests(fork, head)) {
    const baseSource = baseFile === null ? null : git(["show", `${fork}:${baseFile}`]);
    const headSource = head ? git(["show", `${head}:${file}`]) : readFileSync(file, "utf8");
    for (const finding of newUnkeyedFlagStubFindings(baseSource, headSource, file)) {
      console.error(`${file}:${finding.line}: ${finding.message}`);
      failures++;
    }
  }
  if (failures) throw new Error(`${failures} new unkeyed flag stub violation(s); existing unchanged stubs pass`);
  console.log("flag stubs ok");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    checkFlagStubs(process.argv[2] || "origin/production", process.argv[3] || "");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
