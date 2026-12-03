const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const root = resolve(__dirname, "..");
const load = () => import(pathToFileURL(join(root, "scripts/lib/skip-metadata.mjs")).href);

const TODAY = "2026-06-01";

const registry = {
  "eslint-local-rules/example-baseline.json": { rule: "example/no-raw-thing" },
  "eslint.config.mjs": { rule: "exemption paths for a rule scope", format: "config" },
  ".github/scripts/pr-size-policy.json": {
    rule: "ci/pr-size-exclusions",
    keys: ["excludedFiles", "excludedDirectories"],
  },
};

const approval = { rule: "example/no-raw-thing", owner: "@valentin", expires: "2026-12-31" };

function fake({ base = {}, head = {}, changedFiles = Object.keys(head), baseFiles, headFiles } = {}) {
  const readBase = (file) => (file in base ? base[file] : null);
  const readHead = (file) => (file in head ? head[file] : null);
  return {
    changedFiles,
    headFiles: headFiles ?? Object.keys(head),
    baseFiles: baseFiles ?? Object.keys(base),
    readBase,
    readHead,
  };
}

async function auditOf(fixture, { approvals = {}, skipLists = registry, today = TODAY } = {}) {
  const { audit } = await load();
  return audit({ ...fake(fixture), registry: skipLists, approvals, today });
}

test("an entry added to a frozen baseline names no approval and is reported", async () => {
  const problems = await auditOf({
    base: { "eslint-local-rules/example-baseline.json": '{"src/app/old.tsx": 1}\n' },
    head: { "eslint-local-rules/example-baseline.json": '{"src/app/old.tsx": 1, "src/app/new.tsx": 1}\n' },
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /eslint-local-rules\/example-baseline\.json -> "src\/app\/new\.tsx": new exemption/);
  assert.match(problems[0], /scripts\/lib\/skip-approvals\.json/);
  assert.match(problems[0], /rule, a human owner and an expiry date/);
});

test("an added entry with a rule, a human owner and an expiry date passes", async () => {
  const problems = await auditOf(
    { base: { "eslint-local-rules/example-baseline.json": "{}" }, head: { "eslint-local-rules/example-baseline.json": '{"src/app/new.tsx": 1}' } },
    { approvals: { "eslint-local-rules/example-baseline.json": { "src/app/new.tsx": approval } } },
  );
  assert.deepEqual(problems, []);
});

test("a count that grows is a widened exemption and needs its own approval", async () => {
  const problems = await auditOf({
    base: { "eslint-local-rules/example-baseline.json": '{"src/app/old.tsx": 1}' },
    head: { "eslint-local-rules/example-baseline.json": '{"src/app/old.tsx": 3}' },
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /src\/app\/old\.tsx/);
});

test("a count that shrinks is the baseline paying debt down and passes", async () => {
  const problems = await auditOf({
    base: { "eslint-local-rules/example-baseline.json": '{"src/app/old.tsx": 3, "src/app/gone.tsx": 1}' },
    head: { "eslint-local-rules/example-baseline.json": '{"src/app/old.tsx": 1}' },
  });
  assert.deepEqual(problems, []);
});

test("an agent owner never approves an exemption", async () => {
  const problems = await auditOf(
    { base: { "eslint-local-rules/example-baseline.json": "{}" }, head: { "eslint-local-rules/example-baseline.json": '{"src/app/new.tsx": 1}' } },
    { approvals: { "eslint-local-rules/example-baseline.json": { "src/app/new.tsx": { ...approval, owner: "@ht-runner" } } } },
  );
  assert.equal(problems.length, 1);
  assert.match(problems[0], /"@ht-runner" is not a human/);
});

test("an approval with no expiry date is reported even before any new entry", async () => {
  const problems = await auditOf(
    { base: {}, head: {} },
    { approvals: { "eslint-local-rules/example-baseline.json": { "src/app/old.tsx": { rule: "x", owner: "@valentin" } } } },
  );
  assert.equal(problems.length, 1);
  assert.match(problems[0], /needs an expiry date written as "YYYY-MM-DD"/);
});

test("an expired approval fails the build", async () => {
  const problems = await auditOf(
    { base: { "eslint-local-rules/example-baseline.json": "{}" }, head: { "eslint-local-rules/example-baseline.json": '{"src/app/new.tsx": 1}' } },
    { approvals: { "eslint-local-rules/example-baseline.json": { "src/app/new.tsx": { ...approval, expires: "2026-05-31" } } } },
  );
  assert.equal(problems.length, 1);
  assert.match(problems[0], /approval expired on 2026-05-31/);
});

test("a new baseline file is reported until it is registered with a rule, owner and expiry", async () => {
  const problems = await auditOf({
    base: {},
    head: { "eslint-local-rules/design-tokens-baseline.json": "{}" },
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /design-tokens-baseline\.json: new skip list/);

  const registered = await auditOf(
    { base: {}, head: { "eslint-local-rules/design-tokens-baseline.json": "{}" } },
    { skipLists: { ...registry, "eslint-local-rules/design-tokens-baseline.json": { rule: "hypertask-style/design-tokens", owner: "@valentin", expires: "2026-12-31" } } },
  );
  assert.deepEqual(registered, []);

  const unapproved = await auditOf(
    { base: {}, head: { "eslint-local-rules/design-tokens-baseline.json": "{}" } },
    { skipLists: { ...registry, "eslint-local-rules/design-tokens-baseline.json": { rule: "hypertask-style/design-tokens" } } },
  );
  assert.equal(unapproved.length, 2);
});

test("an eslint-disable moved into source without an owner and expiry is reported", async () => {
  const problems = await auditOf({
    base: { "src/app/signout/page.tsx": 'import { a } from "b";\n' },
    head: {
      "src/app/signout/page.tsx":
        'import { a } from "b";\n// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- This server component must expose its gate directly to CI.\nimport { isFeatureEnabled } from "@/lib/flags";\n',
    },
  });
  assert.equal(problems.length, 2);
  assert.ok(problems.some((problem) => /add "-- owner: @name"/.test(problem)));
  assert.ok(problems.some((problem) => /add "-- expires: YYYY-MM-DD"/.test(problem)));
});

test("an eslint-disable naming its rule, owner and expiry date passes", async () => {
  const problems = await auditOf({
    base: { "src/app/signout/page.tsx": 'import { a } from "b";\n' },
    head: {
      "src/app/signout/page.tsx":
        'import { a } from "b";\n// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- owner: @valentin, expires: 2026-12-31\nimport { isFeatureEnabled } from "@/lib/flags";\n',
    },
  });
  assert.deepEqual(problems, []);
});

test("a blanket eslint-disable with no rule named is reported", async () => {
  const problems = await auditOf({
    base: { "src/app/thing.tsx": "export const a = 1;\n" },
    head: { "src/app/thing.tsx": "// eslint-disable-next-line\n// eslint-disable -- owner: @valentin, expires: 2026-12-31\nexport const a = 1;\n" },
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /name the rule in the directive/);
});

test("an eslint-disable quoted inside test source is not a suppression", async () => {
  const problems = await auditOf({
    base: { "tests/example.test.cjs": "const a = 1;\n" },
    head: {
      "tests/example.test.cjs":
        "const a = 1;\nassert.throws(() => run('eslint-disable-next-line local/no-raw-design-shadows */'));\n",
    },
  });
  assert.deepEqual(problems, []);
});

test("a path added to an eslint config exemption list needs an approval", async () => {
  const baseConfig = 'export default [\n  {\n    ignores: [\n      "src/app/layout.tsx",\n    ],\n  },\n];\n';
  const headConfig = 'export default [\n  {\n    ignores: [\n      "src/app/layout.tsx",\n      "src/app/share/page.tsx",\n    ],\n  },\n];\n';
  const problems = await auditOf({
    base: { "eslint.config.mjs": baseConfig },
    head: { "eslint.config.mjs": headConfig },
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /eslint\.config\.mjs -> "src\/app\/share\/page\.tsx": new exemption/);

  const approved = await auditOf(
    { base: { "eslint.config.mjs": baseConfig }, head: { "eslint.config.mjs": headConfig } },
    { approvals: { "eslint.config.mjs": { "src/app/share/page.tsx": { ...approval, rule: "exemption paths for a rule scope" } } } },
  );
  assert.deepEqual(approved, []);
});

test("a path added to the pull request size exclusions needs an approval", async () => {
  const before = JSON.stringify({ cap: 400, excludedFiles: ["package-lock.json"] }, null, 2);
  const after = JSON.stringify({ cap: 400, excludedFiles: ["package-lock.json", "eslint-local-rules/style-guide-suppressions.json"] }, null, 2);
  const problems = await auditOf({
    base: { ".github/scripts/pr-size-policy.json": before },
    head: { ".github/scripts/pr-size-policy.json": after },
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /excludedFiles\/eslint-local-rules\/style-guide-suppressions\.json/);
});

test("the check reads the same registry and approvals the command reads", async () => {
  const { audit } = await load();
  const skipLists = JSON.parse(readFileSync(join(root, "scripts/lib/skip-lists.json"), "utf8"));
  const approvals = JSON.parse(readFileSync(join(root, "scripts/lib/skip-approvals.json"), "utf8"));
  const problems = audit({
    changedFiles: [],
    headFiles: [],
    baseFiles: [],
    readBase: () => null,
    readHead: () => null,
    registry: skipLists,
    approvals,
    today: new Date().toISOString().slice(0, 10),
  });
  assert.deepEqual(problems, []);
});

test("every lint baseline in eslint-local-rules is a registered skip list", async () => {
  const skipLists = JSON.parse(readFileSync(join(root, "scripts/lib/skip-lists.json"), "utf8"));
  const tracked = execFileSync("git", ["ls-files", "eslint-local-rules/*.json", ".github/no-comments-baseline.json"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\n")
    .filter(Boolean);
  assert.ok(tracked.length >= 9, `found ${tracked.length} skip lists`);
  const missing = tracked.filter((file) => !skipLists[file]);
  assert.deepEqual(missing, []);
});

test("the command reads the repository and exits clean on the base it is given", () => {
  const output = execFileSync(process.execPath, [join(root, "scripts/check-skip-metadata.mjs"), "--base", "HEAD"], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, BASE_SHA: "", SKIP_METADATA_BASE: "" },
  });
  assert.match(output, /skip-metadata: no unapproved exemptions against HEAD \(0 changed files\)/);
});
