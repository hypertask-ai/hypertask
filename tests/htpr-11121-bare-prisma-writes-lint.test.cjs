const assert = require("node:assert/strict");
const { resolve } = require("node:path");
const test = require("node:test");
const { Linter } = require("eslint");
const parser = require("@typescript-eslint/parser");

const root = resolve(__dirname, "..");
const rulePromise = import("../eslint-local-rules/no-bare-prisma-writes.mjs");
const ruleId = "hypertask-prisma/no-bare-prisma-writes";

async function lint(source, file = "src/lib/scratch/writes.ts") {
  const { noBarePrismaWritesLintConfig } = await rulePromise;
  return new Linter({ cwd: root }).verify(source, [
    { files: ["**/*.{ts,tsx,js,jsx,mjs,cjs}"], languageOptions: { parser, parserOptions: { ecmaFeatures: { jsx: true } } } },
    noBarePrismaWritesLintConfig,
  ], { filename: resolve(root, file), allowInlineConfig: false });
}

const inAsync = (statement) => `async function run() { ${statement} }`;

for (const method of ["create", "createMany", "update", "updateMany", "upsert", "delete", "deleteMany"]) {
  test(`a bare ${method} fails and an awaited one passes`, async () => {
    const write = `prisma.drafts.${method}({ where: { taskId: 1 } });`;
    const findings = await lint(inAsync(write));
    assert.deepEqual(findings.map((finding) => finding.ruleId), [ruleId]);
    assert.equal(findings[0].severity, 2);
    assert.match(findings[0].message, new RegExp(`^drafts\\.${method} never runs`));
    assert.deepEqual(await lint(inAsync(`await ${write}`)), []);
  });
}

for (const [name, statement] of [
  ["the invite cleanup", "try { await send(); } catch (error) { prisma.invite.deleteMany({ where: { projectId } }); }"],
  ["the task counter", "if (teamId) { prisma.team_Activity.update({ where: { teamId }, data }); }"],
  ["a transaction client", "await prisma.$transaction(async (tx) => { tx.task.update({ where, data }); });"],
  ["a client held on an object", "ctx.db.task.update({ where, data });"],
  ["a voided write", "void prisma.task.update({ where, data });"],
  ["a guarded write", "ready && prisma.task.update({ where, data });"],
  ["a ternary write", "ready ? prisma.task.update({ where, data }) : null;"],
  ["an optional call", "prisma?.task?.update({ where, data });"],
  ["a cast client", "(prisma as Client).task.update({ where, data });"],
  ["a quoted model and method", 'prisma["task"]["update"]({ where, data });'],
]) {
  test(`${name} fails when nothing consumes it`, async () => {
    assert.deepEqual((await lint(inAsync(statement))).map((finding) => finding.ruleId), [ruleId]);
  });
}

for (const [name, statement] of [
  ["returned", "return prisma.task.update({ where, data });"],
  ["chained with then", "prisma.task.update({ where, data }).then(done);"],
  ["voided and chained with catch", "void prisma.task.update({ where, data }).catch(report);"],
  ["assigned", "const write = prisma.task.update({ where, data }); await write;"],
  ["passed to Promise.all", "await Promise.all([prisma.task.update({ where, data })]);"],
  ["passed to a transaction", "await prisma.$transaction([prisma.task.deleteMany({ where })]);"],
  ["passed to waitUntil", "waitUntil(prisma.task.update({ where, data }));"],
  ["returned from an arrow", "await Promise.all(ids.map((id) => prisma.task.delete({ where: { id } })));"],
]) {
  test(`a write ${name} passes`, async () => {
    assert.deepEqual(await lint(inAsync(statement)), []);
  });
}

for (const [file, model] of [
  ["src/pages/api/invite/createInviteLink.ts", "invite"],
  ["src/pages/api/share/createShareLink.ts", "taskSharing"],
]) {
  test(`only the inert ${model} delete is exempt, and only in ${file}`, async () => {
    const inert = inAsync(`prisma.${model}.deleteMany({ where });`);
    assert.deepEqual(await lint(inert, file), []);
    assert.equal((await lint(inert)).length, 1);
    assert.equal((await lint(inAsync(`prisma.${model}.create({ data });`), file)).length, 1);
    assert.equal((await lint(inAsync("prisma.task.deleteMany({ where });"), file)).length, 1);
  });
}

test("same-named methods on other objects pass", async () => {
  assert.deepEqual(await lint(inAsync([
    'response.cookies.delete("ht_session");',
    'url.searchParams.delete("invite");',
    "timers.current.delete(id);",
    "stripe.subscriptions.update(id, data);",
    "cache.delete(id);",
  ].join(" "))), []);
});

test("the rule covers src and leaves tests and scripts alone", async () => {
  const bare = "prisma.task.create({ data });";
  for (const file of ["src/pages/api/x.ts", "src/app/x.tsx", "src/lib/x.mjs"]) {
    assert.equal((await lint(bare, file)).length, 1, file);
  }
  assert.deepEqual((await lint(bare, "scripts/x.mjs")).filter((finding) => finding.ruleId === ruleId), []);
});
