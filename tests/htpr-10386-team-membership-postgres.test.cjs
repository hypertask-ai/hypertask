const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const net = require("node:net");
const path = require("node:path");
const { loadModule } = require("./helpers/loadModule.cjs");
const { withSchemaExtensions } = require("./helpers/schema-extensions.cjs");

const root = path.resolve(__dirname, "..");
const image = process.env.HTPR_PG_IMAGE || "ghcr.io/hypertask-ai/ci-postgres:16-alpine@sha256:721873c34ceb9f8d8fc265984940dc982404c105f19ad51be9fdc5970a6080ea";
const container = `htpr10386-${process.pid}-${Date.now()}`;
const run = (command, args, options = {}) => spawnSync(command, args, { encoding: "utf8", timeout: 120_000, ...options });
const { ensureTeamMembership } = loadModule("src/lib/teamMembership.ts", { "@/lib/prisma": { default: {} } });
let prisma;
let skipReason;
let started = false;

before(async () => {
  if (!process.env.CI && process.env.HT_REQUIRE_PG_TESTS !== "1") {
    skipReason = "CI-only disposable database test";
    return;
  }
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  const url = `postgresql://ht:ht@127.0.0.1:${port}/ht_test`;
  const start = run("docker", ["run", "-d", "--name", container, "-e", "POSTGRES_USER=ht", "-e", "POSTGRES_PASSWORD=ht", "-e", "POSTGRES_DB=ht_test", "-p", `127.0.0.1:${port}:5432`, "--health-cmd", "pg_isready -h 127.0.0.1 -p 5432 -U ht -d ht_test", "--health-interval", "1s", "--health-retries", "30", image]);
  assert.equal(start.status, 0, start.stderr);
  started = true;
  const ready = run("docker", ["exec", container, "sh", "-c", "for i in $(seq 1 60); do pg_isready -h 127.0.0.1 -p 5432 -U ht -d ht_test && exit 0; sleep 0.5; done; exit 1"]);
  assert.equal(ready.status, 0, ready.stderr);
  const schema = run(process.execPath, [path.join(root, "node_modules/prisma/build/index.js"), "migrate", "diff", "--from-empty", "--to-schema", path.join(root, "src/prisma/schema.prisma"), "--script"], { env: { ...process.env, DATABASE_URL: url } });
  assert.equal(schema.status, 0, schema.stderr);
  const apply = run("docker", ["exec", "-i", container, "psql", "-U", "ht", "-d", "ht_test", "-v", "ON_ERROR_STOP=1"], { input: withSchemaExtensions(schema.stdout) });
  assert.equal(apply.status, 0, apply.stderr);
  const { PrismaClient } = require("@prisma/client");
  const { PrismaPg } = require("@prisma/adapter-pg");
  prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
});

after(async () => {
  if (prisma) await prisma.$disconnect();
  if (started) assert.equal(run("docker", ["rm", "-f", container]).status, 0);
});

async function fixture(status) {
  const stamp = `${Date.now()}-${Math.random()}`;
  const user = await prisma.user.create({ data: { uid: stamp, email: `${stamp}@example.invalid` } });
  const account = await prisma.googleAccount.create({ data: { userId: user.id, stripe_customer_id: stamp } });
  const team = await prisma.team.create({ data: { googleAccountId: account.id, totalSeats: 1 } });
  if (status) {
    await prisma.member_Team.create({
      data: { userId: user.id, teamId: team.id, googleAccountId: account.id, status },
    });
  }
  return { input: { googleAccountId: account.id, teamId: team.id, userId: user.id } };
}

const join = (input) => prisma.$transaction((tx) => ensureTeamMembership(input, tx.member_Team));

test("real PG promotes an invited team member inside the outer transaction", { timeout: 30_000 }, async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { input } = await fixture("Invited");

  const result = await join(input);

  assert.equal(result.created, true);
  const row = await prisma.member_Team.findUnique({ where: { userId_teamId: { userId: input.userId, teamId: input.teamId } } });
  assert.equal(row.status, "Accepted");
  assert.ok(row.acceptedAt instanceof Date);
});

test("real PG concurrent board joins for the same team member both succeed", { timeout: 30_000 }, async (t) => {
  if (skipReason) return t.skip(skipReason);
  const { input } = await fixture();

  const results = await Promise.all([join(input), join(input)]);

  assert.deepEqual(results.map((result) => result.created).sort(), [false, true]);
  assert.equal(await prisma.member_Team.count({ where: { userId: input.userId, teamId: input.teamId } }), 1);
});
