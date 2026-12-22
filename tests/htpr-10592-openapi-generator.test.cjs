const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const script = path.join(root, "scripts/openapi-generate.mjs");
const load = () => import(script);
const inventory = JSON.parse(fs.readFileSync(path.join(root, "config/parity/generated-inventory.json"), "utf8"));
const methods = ["get", "post", "put", "patch", "delete", "options", "head"];

function routeDirectories(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) return routeDirectories(target);
    return entry.name === "route.ts" ? [path.dirname(target)] : [];
  });
}

function operationsOf(spec) {
  return Object.entries(spec.paths).flatMap(([openApiPath, item]) =>
    methods.filter((method) => item[method]).map((method) => ({ openApiPath, method, operation: item[method] })),
  );
}

function runCli(args) {
  return spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
}

test("HTPR-10592: Next.js route segments become OpenAPI path templates", async () => {
  const { nextRouteToOpenApiPath } = await load();
  assert.equal(nextRouteToOpenApiPath("/api/mcp/tasks"), "/api/mcp/tasks");
  assert.equal(nextRouteToOpenApiPath("/api/mcp/tasks/[task_id]/comments"), "/api/mcp/tasks/{task_id}/comments");
  assert.equal(nextRouteToOpenApiPath("/api/mcp/[...notFound]"), "/api/mcp/{notFound}");
  assert.equal(nextRouteToOpenApiPath("/api/mcp/a/[x]/b/[y]"), "/api/mcp/a/{x}/b/{y}");
});

test("HTPR-10592: route method exports are read from every export shape", async () => {
  const { extractRouteMethods } = await load();
  const source = [
    "export const GET = wrap(handler)",
    "export async function POST(request) {}",
    "export function DELETE() {}",
    'export { PATCH, handler as PUT } from "./operation";',
    "export const dynamic = 'force-dynamic'",
    "// export const HEAD = nothing",
    "const OPTIONS = 1",
  ].join("\n");
  assert.deepEqual(extractRouteMethods(source), ["GET", "POST", "PUT", "PATCH", "DELETE"]);
});

test("HTPR-10592: the spec is valid OpenAPI 3.1 and covers every MCP route on disk", async () => {
  const { buildOpenApiSpec } = await load();
  const spec = buildOpenApiSpec();
  assert.equal(spec.openapi, "3.1.0");
  assert.deepEqual(spec.servers, [{ url: "https://app.hypertask.ai" }]);
  assert.deepEqual(spec.components.securitySchemes.bearerAuth, { type: "http", scheme: "bearer" });
  assert.ok(spec.info.title && spec.info.version);

  const keys = Object.keys(spec.paths);
  assert.ok(keys.length >= 100, `expected at least 100 paths, saw ${keys.length}`);
  assert.deepEqual(keys, [...keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));

  const base = path.join(root, "src/app/api/mcp");
  const expected = routeDirectories(base)
    .map((directory) => `/api/mcp/${path.relative(base, directory).split(path.sep).join("/")}`.replace(/\/$/, ""))
    .map((route) => route.replace(/\[(?:\.\.\.)?([^\]]+)\]/g, "{$1}"))
    .sort();
  assert.deepEqual([...keys].sort(), expected);

  const operations = operationsOf(spec);
  assert.equal(new Set(operations.map(({ operation }) => operation.operationId)).size, operations.length);
  for (const { openApiPath, method, operation } of operations) {
    const label = `${method} ${openApiPath}`;
    assert.equal(operation.tags.length, 1, label);
    assert.ok(operation.description, label);
    assert.ok(operation.responses["200"], label);
    for (const status of ["400", "401", "403", "404", "429", "500"]) {
      const ref = operation.responses[status]?.$ref;
      assert.ok(ref, `${label} ${status}`);
      assert.ok(spec.components.responses[ref.split("/").pop()], `${label} ${status}`);
    }
    const templated = [...openApiPath.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]);
    assert.deepEqual((spec.paths[openApiPath].parameters ?? []).map((parameter) => parameter.name), templated, label);
  }
  const tagNames = new Set(spec.tags.map((tag) => tag.name));
  assert.ok(operations.every(({ operation }) => tagNames.has(operation.tags[0])));
});

test("HTPR-10592: operations and job tags agree with the parity inventory", async () => {
  const { buildOpenApiSpec, discoverRoutes } = await load();
  const spec = buildOpenApiSpec();
  const rawRoutes = new Map(discoverRoutes().map(({ route }) => [route.replace(/\[(?:\.\.\.)?([^\]]+)\]/g, "{$1}"), route]));
  const generated = Object.fromEntries(
    operationsOf(spec)
      .filter(({ method }) => method !== "head" && method !== "options")
      .map(({ openApiPath, method, operation }) => [`${method.toUpperCase()} ${rawRoutes.get(openApiPath)}`, operation.tags[0]]),
  );
  assert.deepEqual(Object.keys(generated).sort(), [...inventory.surfaces.api].sort());
  assert.deepEqual(generated, Object.fromEntries(Object.keys(generated).map((entry) => [entry, inventory.assignments.api[entry]])));
});

test("HTPR-10592: two builds render byte-identical JSON", async () => {
  const { buildOpenApiSpec, renderOpenApiSpec } = await load();
  assert.equal(renderOpenApiSpec(buildOpenApiSpec()), renderOpenApiSpec(buildOpenApiSpec()));
});

test("HTPR-10592: CLI --out, --check and --summary", async () => {
  const { buildOpenApiSpec, renderOpenApiSpec } = await load();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "htpr-10592-"));
  try {
    const file = path.join(directory, "nested/openapi.json");
    assert.equal(runCli(["--out", file]).status, 0);
    assert.equal(fs.readFileSync(file, "utf8"), renderOpenApiSpec(buildOpenApiSpec()));

    const clean = runCli(["--check", file]);
    assert.equal(clean.status, 0, clean.stderr);

    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace('"openapi": "3.1.0"', '"openapi": "3.0.0"'));
    const drift = runCli(["--check", file]);
    assert.equal(drift.status, 1);
    assert.match(drift.stderr, /OpenAPI drift: .* line 2\./);
    assert.match(drift.stderr, /3\.0\.0/);

    const missing = runCli(["--check", path.join(directory, "absent.json")]);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /does not exist/);

    const summary = JSON.parse(runCli(["--summary"]).stdout);
    assert.equal(summary.openapi, "3.1.0");
    assert.ok(summary.pathCount >= 100 && summary.operationCount >= summary.pathCount && summary.tagCount > 0);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
