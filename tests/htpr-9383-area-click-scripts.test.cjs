const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { existsSync, readFileSync } = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const scriptsDir = ".claude/skills/verify-qa/scripts";
const featureMapDir = ".claude/skills/verify-qa/reference/feature-map";
const areas = {
  "command-palette": "command-palette-drive.mjs",
  "my-tasks": "my-tasks-drive.mjs",
  "trash-and-permanent-delete": "trash-and-permanent-delete-drive.mjs",
  "agents-directory": "agents-directory-drive.mjs",
};
const read = (file) => readFileSync(path.join(root, file), "utf8");

test("new area click scripts parse, use the shared driver and match feature-map slugs", () => {
  for (const [slug, script] of Object.entries(areas)) {
    const file = path.join(scriptsDir, script);
    assert.equal(existsSync(path.join(root, file)), true, `${file} is missing`);
    const checked = spawnSync(process.execPath, ["--check", file], { cwd: root, encoding: "utf8" });
    assert.equal(checked.status, 0, `${script} does not parse: ${checked.stderr}`);
    const source = read(file);
    assert.match(source, /import \{ driveMain \} from "\.\/drive-cli\.mjs"/);
    assert.match(source, new RegExp(`driveMain\\("${slug}", process\\.argv\\.slice\\(2\\), \\{ [a-z]+: "[^"]+" \\}`));
    assert.match(source, /page\.screenshot\(\{ path: path\.join\(dir, /);
    assert.equal(existsSync(path.join(root, featureMapDir, `${slug}.md`)), true, `${slug}.md is missing`);
  }
});

test("new area click scripts are registered in the CLI and hosted drive manifest", () => {
  const drive = read(".claude/skills/verify-hypertask/bin/lib/commands/drive.cjs");
  const run = read("scripts/verify-qa-run.mjs");
  for (const [slug, script] of Object.entries(areas)) {
    assert.match(drive, new RegExp(`"${slug}": "${script}"`));
    assert.match(run, new RegExp(`script: '${script}'`));
    assert.match(run, new RegExp(`expect: '${slug} ok'`));
  }
});

test("the shared drive contract loads cleanly", async () => {
  const cli = await import(path.join(root, scriptsDir, "drive-cli.mjs"));
  const grade = await import(path.join(root, scriptsDir, "drive-grade.mjs"));
  assert.equal(typeof cli.driveMain, "function");
  assert.equal(typeof grade.finish, "function");
  assert.equal(typeof grade.readArgs, "function");
});
