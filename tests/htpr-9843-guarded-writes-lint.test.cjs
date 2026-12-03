const assert = require("node:assert/strict");
const test = require("node:test");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { Linter } = require("eslint");
const parser = require("@typescript-eslint/parser");

const root = resolve(__dirname, "..");
const rulePromise = import("../eslint-local-rules/guarded-writes.mjs");
const ours = (messages) => messages.filter((message) => message.ruleId?.startsWith("hypertask-guarded-write/"));
const ruleIds = (messages) => messages.map((message) => message.ruleId);

async function newFindings(base, head, file = "src/pages/api/labels/updateLabel.ts") {
  const { newGuardedWriteFindings } = await rulePromise;
  return newGuardedWriteFindings(base, head, file);
}

async function lint(code, filename = "src/lib/scratch/guardedWriteCaller.ts") {
  const { guardedWritesLintConfig } = await rulePromise;
  return new Linter({ cwd: root }).verify(
    code,
    [{ files: ["**/*.ts"], languageOptions: { parser } }, guardedWritesLintConfig],
    { filename: resolve(root, filename), allowInlineConfig: false },
  );
}

async function flagsPastBug(fixture, needle, ruleId) {
  const code = readFileSync(resolve(__dirname, "fixtures/htpr-9843", fixture), "utf8");
  const line = code.split("\n").findIndex((text) => text.includes(needle)) + 1;
  assert.ok(line > 0, `${needle} is in ${fixture}`);
  const messages = await newFindings(null, code, `src/lib/scratch/htpr-9843/${fixture.replace(/\.txt$/, "")}`);
  const hit = messages.find((message) => message.ruleId === ruleId && message.line === line);
  assert.ok(hit, `${ruleId} at ${fixture}:${line}, got ${JSON.stringify(messages.map((m) => [m.ruleId, m.line, m.message]))}`);
  return hit;
}

for (const sha of ["7386547a79", "2d1781ccc5"]) {
  test(`HTPR-9625 ${sha}^: the self-join check ahead of the board save fails and names guardedWrite`, async () => {
    const hit = await flagsPastBug(`${sha}-parent-lifecycleRequests.ts.txt`, "await checkAgentBoardDelegation(ctx, agentId, {", "hypertask-guarded-write/guard-inside-save");
    assert.match(hit.message, /checkAgentBoardDelegation checks access outside the save it protects/);
    assert.match(hit.message, /guardedWrite from @\/lib\/db\/guardedWrite/);
  });
}

test("HTPR-9625 e9ec06594f^: an admin guard that falls back to the global client fails", async () => {
  const hit = await flagsPastBug("e9ec06594f-parent-isProjectAdmin.ts.txt", "= prisma,", "hypertask-guarded-write/guard-inside-save");
  assert.match(hit.message, /isProjectAdmin falls back to the global prisma client/);
});

test("HTPR-9465 729031c29d^: a Stripe seat quantity write outside the ledger fails", async () => {
  const hit = await flagsPastBug("729031c29d-parent-syncSeatBilling.ts.txt", "await adapter.updateSubscriptionItem(", "hypertask-guarded-write/seat-write-through-ledger");
  assert.match(hit.message, /settleSeatBillingWrite/);
});

test("the fixed self-join, admin check and seat billing files pass", async () => {
  for (const file of [
    "src/lib/mcp/agents/updateBoards.ts",
    "src/lib/mcp/agents/selfJoin.ts",
    "src/lib/db/guardedWrite.ts",
    "src/utils/controllers/projects/isProjectAdmin.ts",
    "src/lib/syncSeatBilling.ts",
  ]) {
    assert.deepEqual(ours(await lint(readFileSync(resolve(root, file), "utf8"), file)), [], file);
  }
});

test("a guard handed the transaction client that reads on the global client fails", async () => {
  const messages = await lint(`
import prisma from "@/lib/prisma"
import type { GuardClient } from "@/lib/db/guardedWrite"
export async function allowAgentSelfJoin(tx: GuardClient<Reads>, userId: number, agentId: string) {
  return prisma.agent.findFirst({ where: { id: agentId, userId, revokedAt: null } })
}`);
  assert.deepEqual(ours(messages).map((message) => message.ruleId), ["hypertask-guarded-write/transaction-client-in-save"]);
});

test("only guardedWrite may mint a GuardClient", async () => {
  const cast = await lint(`export const decision = allowAgentSelfJoin(tx as unknown as GuardClient<Reads>, 1, "a", [15])`);
  assert.deepEqual(ours(cast).map((message) => message.ruleId), ["hypertask-guarded-write/no-guard-client-cast"]);
  assert.deepEqual(await lint("export const t = (tx: unknown) => tx as GuardClient<Reads>", "src/lib/db/guardedWrite.ts"), []);
});

const guarded = (count) => `
export async function save(database: any, userId: number, projectId: number) {
  return database.$transaction(async (tx: any) => {
${Array.from({ length: count }, () => "    await isProjectMember(userId, projectId)").join("\n")}
    return tx.label.update({ where: { id: 1 }, data: {} })
  })
}`;

test("existing violations a change leaves alone pass; one more fails", async () => {
  assert.equal(ours(await lint(guarded(2), "src/pages/api/labels/updateLabel.ts")).length, 2);
  assert.deepEqual(await newFindings(guarded(2), guarded(2).replace("data: {}", "data: { name: \"x\" }")), []);
  assert.deepEqual(await newFindings(guarded(2), `const unrelated = 1\n${guarded(2)}`), []);
  assert.deepEqual(ruleIds(await newFindings(guarded(2), guarded(3))), ["hypertask-guarded-write/guard-inside-save"]);
});

test("editing a line that already held a violation passes when the count stays", async () => {
  const head = guarded(2).replace("await isProjectMember(userId, projectId)", "const member = await isProjectMember(userId, projectId)");
  assert.deepEqual(await newFindings(guarded(2), head), []);
});

test("a save added after an unchanged guard fails and names guardedWrite", async () => {
  const base = `
export async function save(database: any, userId: number, projectId: number) {
  await isProjectMember(userId, projectId)
  return database.label.update({ where: { id: 1 }, data: {} })
}`;
  const head = base.replace(
    "return database.label.update({ where: { id: 1 }, data: {} })",
    "return database.$transaction(async (tx: any) => tx.label.update({ where: { id: 1 }, data: {} }))",
  );
  assert.deepEqual(await newFindings(null, base), []);
  const findings = await newFindings(base, head);
  assert.deepEqual(ruleIds(findings), ["hypertask-guarded-write/guard-inside-save"]);
  assert.match(findings[0].message, /guardedWrite from @\/lib\/db\/guardedWrite/);
});

test("a file that does not parse fails instead of passing unchecked", async () => {
  const findings = await newFindings(guarded(1), "export const broken = (");
  assert.equal(findings.length, 1);
  assert.equal(findings[0].fatal, true);
});

test("CI runs the base-versus-head check on the exact PR commits", () => {
  const yaml = require("js-yaml");
  const workflow = yaml.load(readFileSync(resolve(root, ".github/workflows/ci-tests.yml"), "utf8"));
  const launcher = workflow.jobs["ci-checks"].steps.find((step) => step.name === "Run independent static checks");
  const lane = launcher.run.match(/lane_guarded_writes\(\) \{[\s\S]*?\n *\}/)?.[0];
  assert.ok(lane?.includes('node scripts/check-guarded-writes.mjs "$BASE_SHA" "$HEAD_SHA"'), "guarded writes is a lane of the static gates");
  assert.equal(launcher.env.BASE_SHA, "${{ github.event.pull_request.base.sha }}");
  assert.equal(launcher.env.HEAD_SHA, "${{ github.event.pull_request.head.sha }}");
});

test("editors see the existing violations as warnings, never as CI errors", async () => {
  const { guardedWritesEditorConfig } = await rulePromise;
  assert.deepEqual(guardedWritesEditorConfig.rules, {
    "hypertask-guarded-write/guard-inside-save": "warn",
    "hypertask-guarded-write/transaction-client-in-save": "warn",
    "hypertask-guarded-write/no-guard-client-cast": "error",
    "hypertask-guarded-write/seat-write-through-ledger": "warn",
  });
});
