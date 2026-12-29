import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { newProjectAccessSpreadFindings } from "../eslint-local-rules/project-access-spread.mjs";
import { changedSources } from "./check-guarded-writes.mjs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

export function checkProjectAccessSpread(base, head) {
  const fork = git("merge-base", base, head || "HEAD").trim();
  const failures = changedSources(fork, head).flatMap(({ file, baseFile }) => {
    const baseSource = baseFile === null ? null : git("show", `${fork}:${baseFile}`);
    const headSource = head ? git("show", `${head}:${file}`) : readFileSync(file, "utf8");
    return newProjectAccessSpreadFindings(baseSource, headSource, file)
      .map((finding) => `${file}:${finding.line}: ${finding.message}`);
  });
  if (failures.length) throw new Error(`${failures.join("\n")}\nThese files spread project access more often than their base did`);
  console.log("project access spread ok");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    checkProjectAccessSpread(process.argv[2] || "origin/production", process.argv[3] || "");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
