const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const { ensureTeamMembership } = loadModule("src/lib/teamMembership.ts", {
  "@/lib/prisma": { default: {} },
});

const input = { googleAccountId: "account_1", teamId: "team_1", userId: 42 };
const key = `${input.userId}:${input.teamId}`;

function makeStore(table) {
  let aborted = false;
  const rejectIfAborted = () => {
    if (aborted) throw new Error("current transaction is aborted, commands ignored until end of transaction block");
  };
  const decorate = (row) => row && { ...row, user: { id: row.userId, displayName: `User ${row.userId}` } };
  return {
    async create({ data }) {
      rejectIfAborted();
      const rowKey = `${data.userId}:${data.teamId}`;
      if (table.has(rowKey)) {
        aborted = true;
        throw { code: "P2002", meta: { target: ["userId", "teamId"] } };
      }
      table.set(rowKey, { id: `member-${rowKey}`, status: "Accepted", ...data });
      return decorate(table.get(rowKey));
    },
    async createMany({ data, skipDuplicates }) {
      rejectIfAborted();
      let count = 0;
      for (const row of data) {
        const rowKey = `${row.userId}:${row.teamId}`;
        if (table.has(rowKey)) {
          if (skipDuplicates) continue;
          aborted = true;
          throw { code: "P2002", meta: { target: ["userId", "teamId"] } };
        }
        table.set(rowKey, { id: `member-${rowKey}`, status: "Accepted", ...row });
        count += 1;
      }
      return { count };
    },
    async updateMany({ where, data }) {
      rejectIfAborted();
      let count = 0;
      for (const row of table.values()) {
        if (row.userId !== where.userId || row.teamId !== where.teamId) continue;
        if (where.status && row.status !== where.status) continue;
        Object.assign(row, data);
        count += 1;
      }
      return { count };
    },
    async findUnique({ where }) {
      rejectIfAborted();
      const rowKey = `${where.userId_teamId.userId}:${where.userId_teamId.teamId}`;
      return decorate(table.get(rowKey));
    },
  };
}

test("htpr-10386 an invited team member is promoted without aborting the outer transaction", async () => {
  const table = new Map([
    [key, { id: "invited_1", ...input, status: "Invited", acceptedAt: null }],
  ]);

  const result = await ensureTeamMembership(input, makeStore(table));

  assert.equal(result.created, true);
  assert.equal(table.get(key).status, "Accepted");
  assert.ok(table.get(key).acceptedAt instanceof Date);
});

test("htpr-10386 an accepted team member is reused without a duplicate key error", async () => {
  const table = new Map([[key, { id: "accepted_1", ...input, status: "Accepted" }]]);

  const result = await ensureTeamMembership(input, makeStore(table));

  assert.equal(result.created, false);
  assert.equal(result.member.id, "accepted_1");
  assert.equal(table.size, 1);
});

test("htpr-10386 concurrent board joins for the same team member both succeed and consume one seat", async () => {
  const table = new Map();

  const results = await Promise.all([
    ensureTeamMembership(input, makeStore(table)),
    ensureTeamMembership(input, makeStore(table)),
  ]);

  assert.deepEqual(results.map((result) => result.created).sort(), [false, true]);
  assert.equal(table.size, 1);
  assert.equal(table.get(key).status, "Accepted");
});
