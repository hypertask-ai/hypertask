const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const script = path.join(root, "scripts/openapi-generate.mjs");
const committed = path.join(root, "src/generated/openapi.json");
const spec = JSON.parse(fs.readFileSync(committed, "utf8"));
const run = (...args) => spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8" });
const bodyOf = (method, route) => spec.paths[route][method].requestBody.content["application/json"].schema;
const queryOf = (route) => new Map(spec.paths[route].get.parameters.map((parameter) => [parameter.name, parameter]));

test("HTPR-10700: the committed spec is current and rich in typed schemas and query parameters", () => {
  const { status, stdout, stderr } = run("--check", "--summary");
  assert.equal(status, 0, stderr);
  const summary = JSON.parse(stdout);
  assert.ok(summary.propertyBlockCount >= 40, stdout);
  assert.ok(summary.queryParameterCount >= 150, stdout);
  assert.ok(summary.typedBodyCount >= 30, stdout);
});

test("HTPR-10700: bodies carry the real task, comment and route validator fields", () => {
  const task = bodyOf("post", "/api/mcp/tasks/create");
  assert.deepEqual(task.required, ["project_id"]);
  assert.equal(task.properties.project_id.type, "integer");
  assert.equal(task.properties.attachments, undefined);

  const comment = bodyOf("post", "/api/mcp/comments");
  assert.deepEqual(comment.required, ["text"]);
  assert.deepEqual(comment.properties.kind.enum, ["question", "qa", "done"]);
  assert.equal(bodyOf("patch", "/api/mcp/comments/{comment_id}").properties.comment_id, undefined);

  assert.deepEqual(bodyOf("post", "/api/mcp/skills/import").required, ["url", "scope"]);
  assert.deepEqual(bodyOf("post", "/api/mcp/cli-error").properties.os.enum, ["linux", "macos", "windows", "other"]);
});

test("HTPR-10700, HTPR-10814: query parameters use the names handlers read and the validator types", () => {
  const tasks = queryOf("/api/mcp/tasks");
  assert.equal(tasks.get("project_id").schema.type, "integer");
  assert.equal(tasks.get("limit").schema.type, "integer");
  assert.ok(tasks.get("filter").content["application/json"].schema.properties.assignee);
  assert.deepEqual(queryOf("/api/mcp/comments").get("sort_order").schema.enum, ["asc", "desc"]);
  assert.ok(queryOf("/api/mcp/projects").has("search"));
  assert.ok(queryOf("/api/mcp/pages/get").has("page_id"));
  assert.deepEqual(queryOf("/api/mcp/decisions").get("status").schema.enum, ["pending", "answered", "cancelled"]);
  assert.ok(queryOf("/api/mcp/time/report").has("running"));
  assert.ok(tasks.has("search"));
  assert.equal(spec.paths["/api/mcp/ai/sessions"].post.parameters, undefined);
});

test("HTPR-10700: the error schema admits both error and message envelopes", () => {
  const { Error: error } = spec.components.schemas;
  assert.deepEqual(error.anyOf, [{ required: ["error"] }, { required: ["message"] }]);
  assert.ok(spec.components.responses.TooManyRequests.headers["Retry-After"]);
});

test("HTPR-10700: --check fails when a validator changes without regenerating", () => {
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), "htpr-10700-"));
  try {
    for (const entry of ["config", "node_modules", "package.json"]) {
      fs.symlinkSync(path.join(root, entry), path.join(copy, entry));
    }
    fs.copyFileSync(path.join(root, "tsconfig.json"), path.join(copy, "tsconfig.json"));
    fs.cpSync(path.join(root, "src"), path.join(copy, "src"), { recursive: true });
    assert.equal(run("--root", copy, "--check", committed).status, 0);
    const validator = path.join(copy, "src/lib/mcp/registry/comments-create.ts");
    const source = fs.readFileSync(validator, "utf8");
    const changed = source.replace("z.enum(['question', 'qa', 'done'])", "z.enum(['question', 'qa'])");
    assert.notEqual(changed, source);
    fs.writeFileSync(validator, changed);
    const after = run("--root", copy, "--check", committed);
    assert.equal(after.status, 1);
    assert.match(after.stderr, /OpenAPI drift/);
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
  }
});

test("HTPR-10822: dotted registry request schemas resolve into typed OpenAPI schemas", () => {
  const spec = JSON.parse(fs.readFileSync(committed, "utf8"));
  for (const endpoint of ["/api/mcp/skills", "/api/mcp/skills/import"]) {
    const schema = spec.paths?.[endpoint]?.post?.requestBody?.content?.["application/json"]?.schema;
    assert.equal(schema?.type, "object", `${endpoint} should expose object request schema`);
    assert.ok(Object.keys(schema?.properties ?? {}).length > 0, `${endpoint} should expose typed properties`);
  }
});
