import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { newRawToastErrorFindings } from "../eslint-local-rules/no-raw-toast-error.mjs";

function git(args) {
  const result = spawnSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr || `git ${args[0]} failed`);
  return result.stdout;
}

export function changedSources(fork, head) {
  const revisions = head ? [fork, head] : [fork];
  const fields = git(["diff", "--name-status", "-z", "-M", "--diff-filter=AMR", ...revisions, "--", "src"]).split("\0");
  const changed = [];
  for (let index = 0; index < fields.length - 1;) {
    const status = fields[index++];
    const from = status.startsWith("R") ? fields[index++] : undefined;
    const file = fields[index++];
    if (/\.(?:[cm]?js|jsx|ts|tsx)$/.test(file)) changed.push({ file, baseFile: status.startsWith("A") ? null : from ?? file });
  }
  return changed;
}

export function checkNoRawToastError(base, head) {
  const fork = git(["merge-base", base, head || "HEAD"]).trim();
  let failures = 0;
  for (const { file, baseFile } of changedSources(fork, head)) {
    const baseSource = baseFile === null ? null : git(["show", `${fork}:${baseFile}`]);
    const headSource = head ? git(["show", `${head}:${file}`]) : readFileSync(file, "utf8");
    for (const finding of newRawToastErrorFindings(baseSource, headSource, file)) {
      console.error(`${file}:${finding.line}: ${finding.message}`);
      failures++;
    }
  }
  if (failures) throw new Error(`${failures} new raw toast.error violation(s); existing ones in unchanged code pass`);
  console.log("raw toast.error check ok");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const base = process.argv[2] || git(["merge-base", "HEAD", "origin/production"]).trim();
    checkNoRawToastError(base, process.argv[3] || "");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
