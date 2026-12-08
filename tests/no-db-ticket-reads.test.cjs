const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const root = path.resolve(__dirname, "..");
const gate = path.join(root, "scripts/check-no-db-ticket-reads.mjs");
const load = () => import(pathToFileURL(gate).href);

const files = (entries) => Object.keys(entries);
const read = (entries) => (file) => entries[file];

test("agent scripts in the live repository never read ticket tables", async () => {
  const { check } = await load();
  assert.deepEqual(check(), []);
});

test("a psql or prisma ticket read in an agent script fails with the fix", async () => {
  const { problems } = await load();
  const seeded = {
    ".claude/skills/foo/run.sh": "psql -c 'SELECT * FROM \"Task\"'\n",
    ".claude/skills/foo/read.mjs": "const rows = await prisma.comment.findMany({});\n",
  };
  const found = problems(files(seeded), read(seeded));
  assert.equal(found.length, 2, found.join("\n"));
  assert.match(found[0], /^\.claude\/skills\/foo\/run\.sh:1 reads tickets through the database\. /);
  assert.match(found[1], /^\.claude\/skills\/foo\/read\.mjs:1 reads tickets through the database\. /);
});

test("docs, tests and fixtures may keep a failing ticket read as a negative case", async () => {
  const { problems } = await load();
  const seeded = {
    ".claude/reference/boards.md": "Never run `psql -c 'SELECT * FROM \"Task\"'`.",
    ".claude/skills/foo/run.test.sh": "psql -c 'SELECT * FROM \"Task\"'\n",
    ".claude/skills/foo/fixtures/read.sh": "psql -c 'SELECT * FROM \"Task\"'\n",
  };
  assert.deepEqual(problems(files(seeded), read(seeded)), []);
});
