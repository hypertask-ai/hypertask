const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const test = require("node:test");
const { fixture, matches } = require("./helpers/agent-board-scope.cjs");

const root = resolve(__dirname, "..");
const rule = import("../eslint-local-rules/project-access-spread.mjs");
const file = "src/lib/scratch/projectAccess.ts";
const kinds = (findings) => findings.map((finding) => finding.messageId ?? finding.message);

async function lint(source) {
  return kinds((await rule).projectAccessSpreadFindings(source, file));
}

async function added(base, head) {
  return kinds((await rule).newProjectAccessSpreadFindings(base, head, file));
}

test("withProjectAccess keeps the access filter whatever OR or AND the caller adds", () => {
  const f = fixture();
  const { getProjectWhere, withProjectAccess } = f.load("src/utils/controllers/projects/getAllIncludes.ts");
  const [granted, , denied] = f.projects;
  for (const teamScope of [null, { teamId: "team", accessBinding: "binding" }]) {
    const access = getProjectWhere(f.user.id, f.agent.id, teamScope);
    for (const key of ["OR", "AND"]) {
      const where = withProjectAccess(access, { [key]: [{ ownerId: f.user.id }] });
      assert.equal(matches(granted, where), true, `${key} keeps the granted board`);
      assert.equal(matches(denied, where), false, `${key} keeps the access filter`);
      assert.equal(matches({ ...granted, ownerId: 99 }, where), false, `${key} keeps the added filter`);
    }
  }
});

test("an agent administers only the boards it was granted", async () => {
  const f = fixture();
  const { administeredProjectIds } = f.load("src/lib/timeTracking.ts", { "@/lib/timeTrackingPersistence": {} });
  assert.deepEqual(await administeredProjectIds(f.user.id, { agentId: f.agent.id }), [15, 4060]);
  assert.deepEqual(await administeredProjectIds(f.user.id, { agentId: f.agent.id, boardIds: [2128] }), []);
  assert.deepEqual(await administeredProjectIds(f.user.id), [15, 4060, 2128]);
});

for (const [name, source] of Object.entries({
  "OR after the spread": "const where = { ...getProjectWhere(1), OR: [{ ownerId: 1 }] }",
  "AND after the spread": "const where = { id: 1, ...getProjectWhere(1), AND: [getProjectWhere(1, agentId)] }",
  "OR before the spread": 'const where = { "OR": [], ...projectContentAccessWhere(1) }',
  "a conditional OR": "const where = { ...getProjectWhere(1), ...(query ? { OR: [{ title: query }] } : {}) }",
  "a conditional access filter": "const where = { ...(userId ? getProjectWhere(userId) : {}), AND: [] }",
  "a named access filter": "const access = getProjectWhere(1); const where = { ...access, OR: [] }",
  "two access filters": "const where = { ...getProjectWhere(1), ...projectContentAccessWhere(1) }",
})) {
  test(`lint reports an erased access filter: ${name}`, async () => {
    assert.deepEqual(await lint(source), ["erasedFilter"]);
  });
}

test("lint accepts composed and nested access filters", async () => {
  assert.deepEqual(await lint("const where = withProjectAccess(getProjectWhere(1), { OR: [{ ownerId: 1 }] })"), []);
  assert.deepEqual(await lint("const where = { project: getProjectWhere(1), OR: [{ userId: 1 }] }"), []);
});

test("existing spreads pass, while a new spread or a new OR beside one fails", async () => {
  const existing = "const where = { id: 1, ...getProjectWhere(1) }";
  assert.deepEqual(await added(existing, `const other = 1\n${existing}`), []);
  assert.deepEqual(await added(null, existing), ["spreadAccess"]);
  assert.deepEqual(await added(existing, `${existing}\nconst more = { id: 2, ...getProjectWhere(1) }`), ["spreadAccess"]);
  assert.deepEqual(await added(existing, existing.replace("id: 1", "OR: []")), ["erasedFilter"]);
  assert.equal((await added(existing, "const where = {")).length, 1);
});

test("the four repaired files hold no erased access filter", async () => {
  const { projectAccessSpreadFindings } = await rule;
  for (const repaired of [
    "src/lib/timeTracking.ts",
    "src/lib/agents/working.ts",
    "src/utils/controllers/reports/velocityReport.ts",
    "src/app/api/projects/planning/route.ts",
  ]) {
    const findings = projectAccessSpreadFindings(readFileSync(resolve(root, repaired), "utf8"), repaired);
    assert.ok(!kinds(findings).includes("erasedFilter"), repaired);
  }
});
