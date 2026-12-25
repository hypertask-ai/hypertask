process.env.FEATURE_FLAG_TYPESCRIPT_PATH = require.resolve("typescript");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { execFileSync } = require("node:child_process");

const folder = "src/lib/flags/definitions";
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "flag-files-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, folder), { recursive: true });
  return root;
}
function flag(root, key, identifier, extra = "") {
  fs.writeFileSync(path.join(root, folder, `${key}.ts`), `export const ${identifier} = "${key}";\nexport default { key: ${identifier}, shippedOn: "2026-10-10", description: "Fixture", ${extra} } as const;\n`);
}

test("generator is deterministic, sorts filenames, exports keys and never rewrites unchanged output", async (t) => {
  const root = fixture(t);
  flag(root, "htpr-9-last", "LAST_FLAG");
  flag(root, "htpr-1-first", "FIRST_FLAG");
  const { generateFlagIndex } = await import("../scripts/generate-flag-index.mjs");
  const first = generateFlagIndex(root);
  const output = path.join(root, folder, "index.generated.ts");
  const before = fs.statSync(output).mtimeMs;
  assert.equal(generateFlagIndex(root), first);
  assert.equal(fs.statSync(output).mtimeMs, before);
  assert.ok(first.indexOf('from "./htpr-1-first"') < first.indexOf('from "./htpr-9-last"'));
  assert.match(first, /export \{ FIRST_FLAG \}/);
  assert.match(first, /export const FLAG_DEFINITIONS = \[\n  flag0,\n  flag1,/);
});

test("generator fails loudly for missing folders, missing definitions, malformed files and unsafe modules", async (t) => {
  const root = fixture(t);
  const { generateFlagIndex } = await import("../scripts/generate-flag-index.mjs");
  assert.throws(() => generateFlagIndex(path.join(root, "missing")), /ENOENT/);
  assert.throws(() => generateFlagIndex(root), /empty or missing/);
  const filename = path.join(root, folder, "htpr-1-first.ts");
  const valid = 'export const FIRST_FLAG = "htpr-1-first";\nexport default { key: FIRST_FLAG, shippedOn: "2026-10-10", description: "Fixture" } as const;';
  for (const source of [
    valid.split("\n")[0],
    valid.replace("export const", "export declare const"),
    valid.replace('description: "Fixture"', ''),
    valid.replace('"2026-10-10"', '"2026-02-31"'),
    valid.replace('key: FIRST_FLAG', 'key: "htpr-2-other"'),
    valid.replace('key: FIRST_FLAG', 'key: FIRST_FLAG, key: FIRST_FLAG'),
    valid.replace('key: FIRST_FLAG', 'key: FIRST_FLAG, ...extra'),
    valid.replace('key: FIRST_FLAG', 'key: FIRST_FLAG, releaseRisk: { risk: "small", reason: "" }'),
    valid + '\nconsole.log("side effect");',
    'import fs from "node:fs";\n' + valid,
    valid.replace('"htpr-1-first"', '"htpr-2-other"'),
    'export const FIRST_FLAG = ;',
  ]) {
    fs.writeFileSync(filename, source);
    assert.throws(() => generateFlagIndex(root), /invalid .*htpr-1-first\.ts/, source);
  }
  fs.writeFileSync(filename, 'import type { FeatureFlagDefinition } from "../definitions";\n' + valid);
  assert.doesNotThrow(() => generateFlagIndex(root));
  flag(root, "htpr-2-other", "FIRST_FLAG");
  assert.throws(() => generateFlagIndex(root), /duplicate feature flag/);
});

test("two independent flag PRs merge without registry conflicts and regenerate both flags", async (t) => {
  const root = fixture(t);
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "-q");
  git("config", "user.name", "Flag test");
  git("config", "user.email", "flag@example.test");
  fs.writeFileSync(path.join(root, ".gitignore"), `${folder}/index.generated.ts\nsrc/lib/flags/keys.generated.ts\n`);
  flag(root, "htpr-1-base", "BASE_FLAG");
  git("add", "."); git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  git("switch", "-qc", "flag-a");
  flag(root, "htpr-2-one", "ONE_FLAG");
  git("add", "."); git("commit", "-qm", "flag one");
  git("switch", "-qc", "flag-b", base);
  flag(root, "htpr-3-two", "TWO_FLAG");
  git("add", "."); git("commit", "-qm", "flag two");
  git("merge", "--no-edit", "flag-a");
  assert.equal(git("diff", "--name-only", "--diff-filter=U"), "");
  const { generateFlagIndex } = await import("../scripts/generate-flag-index.mjs");
  const generated = generateFlagIndex(root);
  assert.match(generated, /export \{ ONE_FLAG \}/);
  assert.match(generated, /export \{ TWO_FLAG \}/);
  assert.equal(git("status", "--porcelain"), "");
  assert.equal(git("ls-files", `${folder}/index.generated.ts`), "");
});

test("release-risk metadata accepts plain risks and the four literal high-risk categories", async () => {
  const { parseFlagFile } = await import("../.github/scripts/feature-flag-registry.mjs");
  const filename = `${folder}/htpr-7389-risk.ts`;
  const source = (risk, extra = "") => `export const RISK_FLAG = "htpr-7389-risk";
export default { key: RISK_FLAG, shippedOn: "2026-10-20", description: "Fixture", releaseRisk: ${risk} ${extra} } as const;`;
  const plain = '{ risk: "small", reason: "Changes an existing screen." }';
  assert.deepEqual(parseFlagFile(source(plain), filename).definition.releaseRisk,
    { risk: "small", reason: "Changes an existing screen." });
  for (const highRisk of ["money", "access", "data-deletion", "customer-email"]) {
    const risk = `{ risk: "new", reason: "Sensitive change.", highRisk: "${highRisk}" }`;
    assert.equal(parseFlagFile(source(risk), filename).definition.releaseRisk.highRisk, highRisk);
    if (["money", "customer-email"].includes(highRisk)) {
      assert.throws(() => parseFlagFile(source(risk, ', kind: "bugfix"'), filename), /money or customer-email flag may not default to Everyone/);
      assert.equal(parseFlagFile(source(risk, ', kind: "bugfix", defaultMode: "OWNER_AND_QA"'), filename).definition.defaultMode, "OWNER_AND_QA");
      assert.equal(parseFlagFile(source(risk, ', defaultMode: "OFF"'), filename).definition.defaultMode, "OFF");
      assert.throws(() => parseFlagFile(source(risk, ', defaultMode: "EVERYONE"'), filename),
        /money or customer-email flag may not default to Everyone/);
    } else {
      assert.equal(parseFlagFile(source(risk, ', kind: "bugfix"'), filename).definition.kind, "bugfix");
      assert.equal(parseFlagFile(source(risk, ', kind: "bugfix", defaultMode: "OWNER_AND_QA"'), filename).definition.defaultMode, "OWNER_AND_QA");
      assert.equal(parseFlagFile(source(risk, ', defaultMode: "OFF"'), filename).definition.defaultMode, "OFF");
      assert.equal(parseFlagFile(source(risk, ', defaultMode: "EVERYONE"'), filename).definition.defaultMode, "EVERYONE");
    }
  }
  for (const highRisk of ['"banana"', '""', 'null', 'undefined', '42', 'category', '`access`']) {
    assert.throws(() => parseFlagFile(source(`{ risk: "new", reason: "Fixture", highRisk: ${highRisk} }`), filename),
      /highRisk must be money, access, data-deletion or customer-email/);
  }
  for (const kind of ["feature", "improvement", "bugfix"]) {
    assert.equal(parseFlagFile(source(plain, `, kind: "${kind}", defaultMode: "EVERYONE"`), filename).definition.defaultMode, "EVERYONE");
  }
  for (const risk of [
    '{ risk: "new", reason: "Fixture", highRisk: "access", extra: true }',
    '{ risk: "new", reason: "Fixture", highRisk: "access", highRisk: "money" }',
    '{ risk: "new", reason: "Fixture", extra: "access" }',
    '{ risk: "new", reason: "Fixture", ...extra }',
  ]) assert.throws(() => parseFlagFile(source(risk), filename), /releaseRisk/);
});


test("release-risk owner requests preserve the exact quote and require literal app ticket URLs", async () => {
  const { parseFlagFile } = await import("../.github/scripts/feature-flag-registry.mjs");
  const filename = `${folder}/htpr-7389-risk.ts`;
  const source = (ownerRequest, extra = "") => `export const RISK_FLAG = "htpr-7389-risk";
export default { key: RISK_FLAG, defaultMode: "OWNER_ONLY", shippedOn: "2026-10-20", description: "Fixture", releaseRisk: { risk: "new", reason: "Fixture", ownerRequest: ${ownerRequest} ${extra} } } as const;`;
  const quote = '" Keep this Owner only for now. "';
  const ticketUrl = '"https://app.hypertask.ai/detail/project-15/7389"';
  const valid = `{ quote: ${quote}, ticketUrl: ${ticketUrl} }`;
  const expected = { quote: " Keep this Owner only for now. ", ticketUrl: "https://app.hypertask.ai/detail/project-15/7389" };
  assert.deepEqual(parseFlagFile(source(valid), filename).definition.releaseRisk.ownerRequest, expected);
  assert.deepEqual(parseFlagFile(source(valid, ', highRisk: "access"'), filename).definition.releaseRisk,
    { risk: "new", reason: "Fixture", highRisk: "access", ownerRequest: expected });
  assert.deepEqual(parseFlagFile(source(`{ "ticketUrl": ${ticketUrl}, "quote": ${quote} }`), filename).definition.releaseRisk.ownerRequest, expected);
  for (const value of ['""', '"   "', '"\\t\\n"', '42', 'null', 'undefined', 'quote', '`Owner only`']) {
    assert.throws(() => parseFlagFile(source(`{ quote: ${value}, ticketUrl: ${ticketUrl} }`), filename),
      /releaseRisk\.ownerRequest\.quote must be a non-blank string literal/, value);
  }
  for (const value of [
    '"https://hypertask.ai/detail/project-15/7389"',
    '"https://example.com/detail/project-15/7389"',
    '"https://app.hypertask.ai.evil.test/detail/project-15/7389"',
    '"https://appXhypertaskXai/detail/project-15/7389"',
    '"http://app.hypertask.ai/detail/project-15/7389"',
    '"https://app.hypertask.ai/detail/project-x/7389"',
    '"https://app.hypertask.ai/detail/project-15/HTPR-7389"',
    '"https://app.hypertask.ai/detail/project-15/7389/"',
    '"https://app.hypertask.ai/detail/project-15/7389?view=all"',
    '"https://app.hypertask.ai/detail/project-15/7389#comment"',
    '" https://app.hypertask.ai/detail/project-15/7389"',
    '"https://app.hypertask.ai/detail/project-15/7389\\n"',
    '""', '42', 'null', 'undefined', 'ticketUrl', '`https://app.hypertask.ai/detail/project-15/7389`',
  ]) {
    assert.throws(() => parseFlagFile(source(`{ quote: ${quote}, ticketUrl: ${value} }`), filename),
      /releaseRisk\.ownerRequest\.ticketUrl must be a string literal like https:\/\/app\.hypertask\.ai\/detail\/project-15\/123/, value);
  }
  for (const value of [
    'null', 'undefined', 'true', '"request"', '[]', 'request', '{}',
    `{ quote: ${quote} }`, `{ ticketUrl: ${ticketUrl} }`,
    `{ quote: ${quote}, quote: ${quote} }`,
    `{ quote: ${quote}, ticketUrl: ${ticketUrl}, extra: true }`,
    `{ quote: ${quote}, url: ${ticketUrl} }`,
    `{ quote, ticketUrl: ${ticketUrl} }`,
    `{ ["quote"]: ${quote}, ticketUrl: ${ticketUrl} }`,
    `{ ...request, ticketUrl: ${ticketUrl} }`,
  ]) {
    assert.throws(() => parseFlagFile(source(value), filename),
      /releaseRisk\.ownerRequest needs exactly literal quote and ticketUrl fields/, value);
  }
  assert.throws(() => parseFlagFile(source(valid, `, ownerRequest: ${valid}`), filename), /releaseRisk needs literal/);
});

test("internal kind parses without releasing it and refuses Everyone", async () => {
  const { parseFlagFile } = await import("../.github/scripts/feature-flag-registry.mjs");
  const filename = `${folder}/htpr-7389-internal.ts`;
  const source = (extra = "") => `export const INTERNAL_FLAG = "htpr-7389-internal";
export default { key: INTERNAL_FLAG, kind: "internal", shippedOn: "2026-10-20", description: "Fixture" ${extra} } as const;`;
  assert.equal(parseFlagFile(source(), filename).definition.kind, "internal");
  assert.equal(parseFlagFile(source(', defaultMode: "OWNER_AND_QA"'), filename).definition.defaultMode, "OWNER_AND_QA");
  assert.throws(() => parseFlagFile(source(', defaultMode: "EVERYONE"'), filename), /internal flag may not default to Everyone/);
});


test("owner-request metadata rejects malformed evidence but still accepts the exact checkout rollout request", async () => {
  const { parseFlagFile } = await import("../.github/scripts/feature-flag-registry.mjs");
  const filename = "src/lib/flags/definitions/htpr-7551-start-plan-checkout.ts";
  const source = `import type { FeatureFlagDefinition } from "../definitions";

export const HTPR_7551_START_PLAN_CHECKOUT_FLAG = "htpr-7551-start-plan-checkout";

export default {
  key: HTPR_7551_START_PLAN_CHECKOUT_FLAG,
  kind: "feature",
  defaultMode: "OWNER_ONLY",
  shippedOn: "2026-10-21",
  releaseRisk: {
    risk: "new",
    reason: "Adds server-selected paid plan checkout and trial terms.",
    highRisk: "money",
    ownerRequest: {
      quote: "this one goes behind a feature flag that is only on for me at first pls. Don't release to everyone right away.",
      ticketUrl: "https://app.hypertask.ai/detail/project-15/7511",
    },
  },
  description: "Owner-only preview of Start-plan checkout with server-selected monthly Pro pricing and trial terms.",
} as const satisfies FeatureFlagDefinition;
`;
  const parsed = parseFlagFile(source, filename).definition;
  assert.equal(parsed.defaultMode, "OWNER_ONLY");
  assert.equal(parsed.releaseRisk.highRisk, "money");
  assert.deepEqual(parsed.releaseRisk.ownerRequest, {
    quote: "this one goes behind a feature flag that is only on for me at first pls. Don't release to everyone right away.",
    ticketUrl: "https://app.hypertask.ai/detail/project-15/7511",
  });
  for (const replacement of ['ticketUrl: "https://evil.test/7511"', 'ticketUrl: evidence', 'quote: ""', 'quote: "ok", extra: true']) {
    const invalid = replacement.startsWith("ticketUrl")
      ? source.replace('ticketUrl: "https://app.hypertask.ai/detail/project-15/7511"', replacement)
      : source.replace(/quote: "[^\n]+",/, replacement + ",");
    assert.throws(() => parseFlagFile(invalid, filename), /ownerRequest/);
  }
  assert.deepEqual(parseFlagFile(source, filename).definition, parsed);
});
