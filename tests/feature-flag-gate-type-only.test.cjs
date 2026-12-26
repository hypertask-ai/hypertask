process.env.FEATURE_FLAG_TYPESCRIPT_PATH = require.resolve("typescript");
const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");

const scriptUrl = pathToFileURL(path.resolve(__dirname, "../.github/scripts/feature-flag-gate.mjs")).href;
const AUTH_PATH = "src/app/login/EmailAuth/useEmailAuth.ts";
const SUBSCRIPTION_PATH = "src/lib/subscription.ts";
const authSource = (config) => `const authConfig = { abTest: { urlParam: "v" } };\nexport const param = ${config}.abTest?.urlParam || 'variant';\n`;
const subscriptionSource = (extra = "") => `export function cancel(active: boolean) {\n  if (!active) console.log("none");\n${extra}}\n`;

for (const [name, file, base, head] of [
  ["removed any cast", AUTH_PATH, authSource("(authConfig as any)"), authSource("authConfig")],
  ["interface and alias", "src/a.ts", "export const x = 1;", "interface A { a: string }\ntype B = A;\nexport const x = 1;"],
  ["branded annotation", "src/a.ts", "export const f = (id) => id;", "type BrandId = string & { b: 1 };\nexport const f = (id: BrandId): BrandId => id;"],
  ["satisfies", "src/a.ts", "export const x = { a: 1 };", "export const x = { a: 1 } satisfies object;"],
  ["as const", "src/a.ts", 'export const x = ["a"];', 'export const x = ["a"] as const;'],
  ["import type", "src/a.ts", 'import { Foo } from "./bar";\nexport const x: Foo = 1;', 'import type { Foo } from "./bar";\nexport const x: Foo = 1;'],
  ["tsx props", "src/a.tsx", "export const A = (p) => <b id={p.id}> hi</b>;", "type P = { id: string };\nexport const A = (p: P) => <b id={(p as P).id}> hi</b>;"],
]) {
  test(`type-only: ${name}`, async () => {
    const { isZeroEmittedJsTypeOnly } = await import(scriptUrl);
    assert.equal(isZeroEmittedJsTypeOnly(file, base, head), true);
    assert.equal(isZeroEmittedJsTypeOnly(file, head, base), true);
  });
}

for (const [name, file, base, head] of [
  ["bare return", "src/a.ts", "export function f() { g(); }", "export function f() { g(); return; }"],
  ["return undefined", "src/a.ts", "export function f() { return; }", "export function f() { return undefined; }"],
  ["precedence", "src/a.ts", "export const x = (a + b) * c;", "export const x = a + b * c;"],
  ["optional chain boundary", "src/a.ts", "export const x = (a?.b as any).c;", "export const x = a?.b.c;"],
  ["constructor callee", "src/a.ts", "export const x = new (a().b)();", "export const x = new a().b();"],
  ["unary operator", "src/a.ts", "export const x = !a;", "export const x = -a;"],
  ["declaration kind", "src/a.ts", "export const x = 1;", "export let x = 1;"],
  ["side-effect import", "src/a.ts", 'import "./side-effect";\nexport const x = 1;', "export const x = 1;"],
  ["string", "src/a.ts", 'export const x = "a";', 'export const x = "b";'],
  ["condition", "src/a.ts", "if (a) g();", "if (b) g();"],
  ["enum value", "src/a.ts", "export enum E { A = 1 }", "export enum E { A = 2 }"],
  ["namespace", "src/a.ts", "export namespace N { export const a = 1; }", "export namespace N { export const a = 2; }"],
  ["parameter property", "src/a.ts", "export class C { constructor(x: number) {} }", "export class C { constructor(public x: number) {} }"],
  ["JSX prop", "src/a.tsx", 'export const A = () => <b id="a" />;', 'export const A = () => <b id="b" />;'],
  ["JSX text space", "src/a.tsx", "export const A = () => <b>hi</b>;", "export const A = () => <b> hi</b>;"],
  ["directive moved below a type", "src/a.ts", '"use server";\nexport const x = 1;', 'type T = 1;\n"use server";\nexport const x = 1;'],
  ["bundler comment", "src/a.ts", 'export const x = import("./b");', 'export const x = import(/* webpackIgnore: true */ "./b");'],
  ["moved bundler pragma", "src/a.ts", "/*#__PURE__*/ audit();\nsendEmail();", "audit();\n/*#__PURE__*/ sendEmail();"],
  ["syntax error", "src/a.ts", "export const x = 1;", "export const x = ;"],
  ["flag definition", "src/lib/flags/definitions/foo.ts", "export const x = 1;", "export const x: number = 1;"],
  ["plain JavaScript", "src/a.js", "export const x = 1;", "export const x = 1;"],
  ["declaration file", "src/a.d.ts", "export type A = 1;", "export type A = 2;"],
  ["new file", "src/a.ts", null, "export type A = 1;"],
]) {
  test(`not type-only: ${name}`, async () => {
    const { isZeroEmittedJsTypeOnly } = await import(scriptUrl);
    assert.equal(isZeroEmittedJsTypeOnly(file, base, head), false);
    assert.equal(isZeroEmittedJsTypeOnly(file, head, base), false);
  });
}

async function evaluateChange(t, tag, changes) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flag-gate-type-only-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, {
    cwd: dir, encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: os.devNull },
  }).trim();
  const commit = (files) => {
    for (const [file, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), content);
    }
    git("add", "-A");
    git("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-q", "-m", "fixture");
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "--initial-branch=main");
  const baseSha = commit({
    "src/lib/flags/keys.ts": 'export const OTHER_FLAG = "htpr-1-other";\n',
    "src/lib/flags.ts": 'import { OTHER_FLAG } from "@/lib/flags/keys";\nconst FEATURE_FLAG_DEFINITIONS = [\n  { key: OTHER_FLAG, description: "fixture" },\n];\nconst DEFAULT_FEATURE_FLAG_MODE = "OWNER_AND_QA";\n',
    [AUTH_PATH]: authSource("(authConfig as any)"),
    [SUBSCRIPTION_PATH]: subscriptionSource(),
  });
  const headSha = commit(changes);
  const { evaluate } = await import(scriptUrl);
  const original = process.cwd();
  process.chdir(dir);
  try {
    return evaluate({ title: `HTPR-2 [${tag}] tidy types`, baseSha, headSha });
  } finally {
    process.chdir(original);
  }
}

test("removing an any cast in auth code needs no flag", async (t) => {
  const result = await evaluateChange(t, "REFACTOR", { [AUTH_PATH]: authSource("authConfig") });
  assert.equal(result.pass, true, result.reason);
  assert.equal(result.ownerReview, "exempt-ui");
  assert.match(result.reason, /Verified type-only/);
});

for (const tag of ["REFACTOR", "SPEED"]) {
  test(`[${tag}] adding return undefined in subscription code needs a flag`, async (t) => {
    const result = await evaluateChange(t, tag, { [SUBSCRIPTION_PATH]: subscriptionSource("  return undefined;\n") });
    assert.equal(result.pass, false);
    assert.match(result.reason, /src\/lib\/subscription\.ts/);
  });
}

test("a type-only file does not hide a runtime edit in another file", async (t) => {
  const result = await evaluateChange(t, "REFACTOR", {
    [AUTH_PATH]: authSource("authConfig"),
    [SUBSCRIPTION_PATH]: subscriptionSource("  return undefined;\n"),
  });
  assert.equal(result.pass, false);
  assert.match(result.reason, /src\/lib\/subscription\.ts/);
  assert.doesNotMatch(result.reason, /useEmailAuth/);
});
