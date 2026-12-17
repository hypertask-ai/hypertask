#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { pathToFileURL } from "node:url";

export const AGENTS_MAX_BYTES = 3400;

export const BANNED_FILES = [
  ".claude/reference/ci.md",
  ".claude/reference/cli.md",
  ".claude/reference/github-pr-reads.md",
  ".claude/reference/previews.md",
  ".claude/reference/workflow.md",
  ".claude/skills/CHANGELOG.md",
  ".claude/skills/RULE-MAP.md",
  ".claude/skills/RULES-product.md",
  ".claude/skills/artifact-wireframe/SKILL.md",
  ".claude/skills/design-lead/SKILL.md",
  ".claude/skills/figma-design/SKILL.md",
  ".claude/skills/verify-on-phone/SKILL.md",
  ".claude/skills/verify-qa/SKILL.md",
  ".claude/skills/verify-design/SKILL.md",
  ".claude/skills/verify-visual/SKILL.md",
  "CONTEXT.md",
  "GATES-HYCI-205.md",
  "docs/writing/i-have-adhd.md",
  "docs/writing/unslop.md",
];

const STARTUP_MAP = "AGENTS.md";
const REFERENCE = /^\.claude\/reference\/[^/]+\.md$/;
export const BANNED_ROOT_DOC = /^[^/]+_(?:PLAN|SPEC|IMPLEMENTATION|GUIDE|SETUP|SYSTEM|USAGE)\.md$/;
const LINK = /\[[^\]]*\]\(([^)\s]+)\)/g;
const ENFORCEMENT = /`((?:\.claude\/hooks|scripts|eslint-local-rules|\.github\/scripts|\.github\/workflows)\/[^`]+)`/g;

const root = join(import.meta.dirname, "..");

const targets = (text) => [...text.matchAll(LINK)].map((match) => match[1]).filter((target) => !/^(?:[a-z]+:|#)/i.test(target)).map((target) => target.split("#")[0]).filter(Boolean);

export function problems(files, read, exists = (file) => existsSync(join(root, file))) {
  const found = [];
  for (const path of files) {
    if (BANNED_ROOT_DOC.test(path)) {
      found.push(`${path} is a root scratch doc and must not be added. Put lasting docs in docs/ or encode the rule in code.`);
      continue;
    }
    if (path === STARTUP_MAP) {
      const bytes = Buffer.byteLength(read(path));
      if (bytes > AGENTS_MAX_BYTES) found.push(`${STARTUP_MAP} is ${bytes} bytes, over the ${AGENTS_MAX_BYTES}-byte budget. Cut a rule or point at its reference file.`);
    }
    if (path !== STARTUP_MAP && !REFERENCE.test(path)) continue;
    const text = read(path);
    for (const target of targets(text)) {
      if (!exists(normalize(join(dirname(path), target)))) found.push(`${path} links to ${target}, which does not exist. Fix the link or delete the line.`);
    }
    if (!REFERENCE.test(path)) continue;
    for (const [, file] of text.matchAll(ENFORCEMENT)) {
      if (!exists(file)) found.push(`${path} names the gate ${file}, which does not exist. Cite the gate that runs or delete the line.`);
    }
  }
  for (const file of BANNED_FILES) {
    if (exists(file)) found.push(`${file} is retired and must stay deleted. Keep the rule in ${STARTUP_MAP} and .claude/reference/rule-checks.md.`);
  }
  return found;
}

export function check(dir = root) {
  const listed = execFileSync("git", ["ls-files", "-z", "*.md", ".claude/reference"], { cwd: dir, encoding: "utf8" });
  return problems(listed.split("\0").filter((path) => path && (!path.includes("/") || REFERENCE.test(path)) && existsSync(join(dir, path))), (path) => readFileSync(join(dir, path), "utf8"), (file) => existsSync(join(dir, file)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const found = check();
  if (found.length) {
    console.error(found.join("\n"));
    process.exitCode = 1;
  }
}
