#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { audit } from "./lib/skip-metadata.mjs";

const root = new URL("../", import.meta.url);
const explicitEnv = ["SKIP_METADATA_BASE", "BASE_SHA"].map((name) => process.env[name]).find(Boolean);
const flagIndex = process.argv.indexOf("--base");
const explicit = (flagIndex === -1 ? undefined : process.argv[flagIndex + 1]) ?? explicitEnv;

function git(args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
}

function refExists(ref) {
  try {
    git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

function mergeBase(ref) {
  try {
    return git(["merge-base", ref, "HEAD"]).trim();
  } catch {
    return null;
  }
}

const requested = explicit ?? "origin/production";
if (!explicit && !refExists(requested)) {
  console.log(`skip-metadata: no base commit (${requested} is absent in this build), so there is no diff to check.`);
  process.exit(0);
}

const base = mergeBase(requested);
if (!base) {
  console.error(`skip-metadata: base ${requested} is not available. Fetch it before running this check.`);
  process.exit(1);
}

const lines = (output) => output.split("\n").filter(Boolean);
const changedFiles = lines(git(["diff", "--name-only", base, "HEAD"]));
const headFiles = lines(git(["ls-tree", "-r", "--name-only", "HEAD"]));
const baseFiles = lines(git(["ls-tree", "-r", "--name-only", base]));

const readHead = (file) => {
  try {
    return readFileSync(new URL(file, root), "utf8");
  } catch {
    return null;
  }
};

const readBase = (file) => {
  try {
    return git(["show", `${base}:${file}`]);
  } catch {
    return null;
  }
};

const readJson = (file) => JSON.parse(readFileSync(new URL(file, root), "utf8"));
const registry = readJson("scripts/lib/skip-lists.json");
const approvals = readJson("scripts/lib/skip-approvals.json");
const today = new Date().toISOString().slice(0, 10);

const problems = audit({ changedFiles, headFiles, baseFiles, readBase, readHead, registry, approvals, today });
if (problems.length) {
  console.error(`skip-metadata: ${problems.length} unapproved exemption${problems.length === 1 ? "" : "s"} against ${requested}\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
  process.exit(1);
}
console.log(`skip-metadata: no unapproved exemptions against ${requested} (${changedFiles.length} changed files)`);
