const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { dirname, join } = require("node:path");
const { pathToFileURL } = require("node:url");

const repoRoot = join(__dirname, "..");
const checkerPath = join(repoRoot, "scripts/check-pages-api-inventory.mjs");
const INVENTORY = "scripts/lib/pages-api-inventory.json";
const API_ROOT = "src/pages/api";

let checkerPromise;
const loadChecker = () => (checkerPromise ??= import(pathToFileURL(checkerPath).href));

const roots = [];
const makeRoot = ({ files = {}, routes = {}, vercel } = {}) => {
  const root = mkdtempSync(join(tmpdir(), "pages-api-inventory-"));
  roots.push(root);
  for (const [file, source] of Object.entries(files)) {
    const full = join(root, file);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, source);
  }
  mkdirSync(dirname(join(root, INVENTORY)), { recursive: true });
  writeFileSync(join(root, INVENTORY), JSON.stringify({ routes }, null, 2));
  if (vercel) writeFileSync(join(root, "vercel.json"), JSON.stringify(vercel, null, 2));
  return root;
};

const listRouteFiles = (dir, prefix = "") => {
  const files = [];
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      files.push(...listRouteFiles(full, `${prefix}${name}/`));
    } else if (/\.(tsx?|jsx?)$/.test(name)) {
      files.push(`${API_ROOT}/${prefix}${name}`);
    }
  }
  return files;
};

test.after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

test("live repo inventory has zero violations and covers every tracked route", async () => {
  const { validateInventory } = await loadChecker();

  assert.deepEqual(validateInventory(repoRoot), []);

  const inventory = JSON.parse(readFileSync(join(repoRoot, INVENTORY), "utf8"));
  assert.deepEqual(Object.keys(inventory.routes).sort(), listRouteFiles(join(repoRoot, API_ROOT)));
  assert.equal(inventory.routes["src/pages/api/stripe/webhook.ts"], "external-webhook-or-queue");
  assert.equal(inventory.routes["src/pages/api/queues/sweep.ts"], "external-webhook-or-queue");
});

test("a tracked route missing from the inventory fails", async () => {
  const { validateInventory } = await loadChecker();
  const root = makeRoot({ files: { "src/pages/api/live.ts": "export default 1;" } });

  const violations = validateInventory(root);

  assert.equal(violations.length, 1);
  assert.match(violations[0], /^MISSING: src\/pages\/api\/live\.ts/);
  assert.match(violations[0], /scripts\/lib\/pages-api-inventory\.json/);
  assert.match(violations[0], /active-internal/);
});

test("an inventory row whose route no longer exists fails", async () => {
  const { validateInventory } = await loadChecker();
  const root = makeRoot({
    files: { "src/pages/api/live.ts": "export default 1;" },
    routes: {
      "src/pages/api/live.ts": "active-internal",
      "src/pages/api/retired.ts": "active-internal",
    },
  });

  const violations = validateInventory(root);

  assert.equal(violations.length, 1);
  assert.match(violations[0], /^STALE: src\/pages\/api\/retired\.ts/);
  assert.match(violations[0], /Delete its row/);
});

test("a QStash webhook classed as unreferenced-candidate fails", async () => {
  const { validateInventory } = await loadChecker();
  const root = makeRoot({
    files: {
      "src/pages/api/queues/job.ts":
        'import { withQstashSignature } from "@/lib/qstash";\nexport default withQstashSignature(handler);\n',
    },
    routes: { "src/pages/api/queues/job.ts": "unreferenced-candidate" },
  });

  const violations = validateInventory(root);

  assert.equal(violations.length, 1);
  assert.match(violations[0], /^MISCLASSIFIED: src\/pages\/api\/queues\/job\.ts/);
  assert.match(violations[0], /QStash signature verification/);
  assert.match(violations[0], /external-webhook-or-queue/);
});

test("a vercel.json cron classed as unreferenced-candidate fails", async () => {
  const { validateInventory } = await loadChecker();
  const root = makeRoot({
    files: { "src/pages/api/cron/job.ts": "export default handler;" },
    routes: { "src/pages/api/cron/job.ts": "unreferenced-candidate" },
    vercel: { crons: [{ path: "/api/cron/job", schedule: "* * * * *" }] },
  });

  const violations = validateInventory(root);

  assert.equal(violations.length, 1);
  assert.match(violations[0], /^MISCLASSIFIED: src\/pages\/api\/cron\/job\.ts/);
  assert.match(violations[0], /listed in vercel\.json crons/);
});

test("an unknown category fails", async () => {
  const { validateInventory } = await loadChecker();
  const root = makeRoot({
    files: { "src/pages/api/live.ts": "export default 1;" },
    routes: { "src/pages/api/live.ts": "probably-dead" },
  });

  const violations = validateInventory(root);

  assert.equal(violations.length, 1);
  assert.match(violations[0], /^INVALID CATEGORY: src\/pages\/api\/live\.ts/);
  assert.match(violations[0], /external-webhook-or-queue, active-internal, unreferenced-candidate/);
});
