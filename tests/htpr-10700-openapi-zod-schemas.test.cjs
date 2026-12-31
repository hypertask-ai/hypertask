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
  assert.ok(summary.typedBodyCount >= 77, stdout);
  assert.ok(summary.typedResponseCount >= 56, stdout);
  assert.ok(summary.untypedWriteCount <= 32, stdout);
});

test("HTPR-10858: write bodies publish the fields and required lists handlers enforce", () => {
  const required = {
    "post /api/mcp/agents/create": ["display_name"],
    "post /api/mcp/custom-fields": ["project_id", "name"],
    "post /api/mcp/decisions": ["question", "options"],
    "patch /api/mcp/decisions/{id}": ["action"],
    "post /api/mcp/drafts": ["draft_type", "text"],
    "post /api/mcp/pages/restore": ["version_id"],
    "post /api/mcp/projects/{projectId}/labels": ["name"],
    "post /api/mcp/projects/{projectId}/sections": ["title"],
    "post /api/mcp/reports/create": ["project_id", "slug", "title", "body_html"],
    "post /api/mcp/reports/status-update": ["project_id"],
    "post /api/mcp/tasks/attachments": ["files"],
    "post /api/mcp/time/log": ["task", "minutes"],
  };
  for (const [operation, fields] of Object.entries(required)) {
    const schema = bodyOf(...operation.split(" "));
    assert.deepEqual(schema.required, fields, operation);
    for (const field of fields) assert.ok(Object.keys(schema.properties[field]).length > 0, `${operation} ${field}`);
  }
  assert.equal(bodyOf("post", "/api/mcp/drafts").properties.task_id.type, "integer");
  assert.ok(bodyOf("post", "/api/mcp/pages/restore").properties.page_id);
  assert.ok(bodyOf("post", "/api/mcp/tasks/attachments").properties.files.items.properties.filename);
});

test("HTPR-10858: the webhook body offers the agent and board variants", () => {
  const { required, content } = spec.paths["/api/mcp/webhooks"].post.requestBody;
  const [agent, board] = content["application/json"].schema.anyOf;
  assert.equal(required, true);
  assert.deepEqual(agent.required, ["agent_id"]);
  assert.equal(agent.properties.url.type, "string");
  assert.deepEqual(board.required, ["project_id", "url"]);
});

test("HTPR-10700: bodies carry the real task, comment and route validator fields", () => {
  const task = bodyOf("post", "/api/mcp/tasks/create");
  assert.deepEqual(task.required, ["project_id"]);
  assert.equal(task.properties.project_id.type, "integer");
  assert.equal(task.properties.attachments, undefined);

  const comment = bodyOf("post", "/api/mcp/comments");
  assert.deepEqual(comment.required, ["text"]);
  assert.deepEqual(comment.properties.kind.enum, ["question", "qa", "done", "activity"]);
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
    const changed = source.replace("z.enum(['question', 'qa', 'done', 'activity'])", "z.enum(['question', 'qa'])");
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

const successOf = (method, route, status = "200") => spec.paths[route][method].responses[status].content["application/json"].schema;

test("HTPR-10849: success responses carry the registry response models", () => {
  const labels = successOf("get", "/api/mcp/projects/{projectId}/labels");
  assert.deepEqual(labels.required, ["success", "projectId", "labels", "nextCursor"]);
  assert.deepEqual(labels.properties.labels, { type: "array", items: { $ref: "#/components/schemas/LabelSummary" } });
  const [created, dryRun] = successOf("post", "/api/mcp/tasks/create").anyOf;
  assert.deepEqual(created.properties.task, { $ref: "#/components/schemas/TaskDetail" });
  assert.equal(dryRun.properties.dry_run.const, true);
  assert.equal(successOf("get", "/api/mcp/inbox/list").anyOf.length, 2);
  assert.ok(successOf("post", "/api/mcp/decisions", "201").properties.comment_id);
});

test("HTPR-10849: every error response declares RFC 9457 Problem Details", () => {
  const { schemas, responses } = spec.components;
  for (const field of ["type", "title", "status", "detail", "instance", "success", "error", "code"]) {
    assert.ok(schemas.ProblemDetails.properties[field], field);
  }
  assert.deepEqual(schemas.ProblemDetails.required, ["type", "title", "status", "detail"]);
  for (const [name, { content }] of Object.entries(responses)) {
    assert.equal(content["application/problem+json"].schema.$ref, "#/components/schemas/ProblemDetails", name);
  }
  for (const [route, item] of Object.entries(spec.paths)) {
    for (const [method, operation] of Object.entries(item).filter(([key]) => key !== "parameters")) {
      for (const status of ["400", "401", "403", "404", "409", "422", "429", "500"]) {
        const name = operation.responses[status]?.$ref.split("/").pop();
        assert.ok(responses[name], `${method} ${route} ${status}`);
      }
    }
  }
});

test("HTPR-10849: Idempotency-Key is documented exactly where handlers read it", () => {
  const { IdempotencyKey: header } = spec.components.parameters;
  assert.deepEqual([header.name, header.in, header.required], ["Idempotency-Key", "header", false]);
  const reference = "#/components/parameters/IdempotencyKey";
  const keyed = Object.entries(spec.paths).flatMap(([route, item]) =>
    Object.entries(item)
      .filter(([, operation]) => operation.parameters?.some(({ $ref }) => $ref === reference))
      .map(([method]) => `${method} ${route}`),
  );
  assert.deepEqual(keyed, [
    "post /api/mcp/admin/agents",
    "post /api/mcp/admin/keys",
    "post /api/mcp/admin/tokens",
    "post /api/mcp/agents/create",
    "post /api/mcp/agents/runs/{id}/activities",
    "post /api/mcp/chat/rooms/{roomId}/messages",
    "post /api/mcp/chat/sessions/{sessionId}/messages",
    "post /api/mcp/comments",
    "post /api/mcp/custom-fields",
    "post /api/mcp/decisions",
    "post /api/mcp/drafts",
    "post /api/mcp/pages/create",
    "post /api/mcp/projects/{projectId}/labels",
    "post /api/mcp/projects/{projectId}/sections",
    "post /api/mcp/reports/create",
    "post /api/mcp/skills",
    "post /api/mcp/tasks/attachments",
    "post /api/mcp/tasks/create",
    "post /api/mcp/tasks/escalate",
    "post /api/mcp/tasks/evidence",
    "post /api/mcp/tasks/move",
    "post /api/mcp/tasks/update",
    "post /api/mcp/teams/{teamId}/boards",
    "post /api/mcp/time/log",
    "post /api/mcp/time/start",
    "post /api/mcp/view",
    "post /api/mcp/webhooks",
  ]);
});

const operations = Object.entries(spec.paths).flatMap(([route, item]) =>
  Object.entries(item).filter(([key]) => key !== "parameters").map(([method, operation]) => ({ name: `${method} ${route}`, operation })),
);
const successes = operations.flatMap(({ name, operation }) =>
  Object.entries(operation.responses).filter(([status]) => status < "300").map(([status, response]) => ({ name: `${name} ${status}`, response })),
);

test("HTPR-10906: success responses publish typed schemas", () => {
  const bare = successes.filter(({ response }) => {
    const schema = response.content?.["application/json"]?.schema;
    return schema && Object.keys(schema).join() === "type";
  });
  assert.ok(bare.length <= 20, bare.map(({ name }) => name).join("\n"));
  const [listed] = successOf("get", "/api/mcp/tasks").anyOf;
  assert.deepEqual(listed.properties.tasks.items, { $ref: "#/components/schemas/TaskSummary" });
  assert.deepEqual(successOf("get", "/api/mcp/projects").properties.projects.items, { $ref: "#/components/schemas/ProjectSummary" });
  assert.equal(successOf("get", "/api/mcp/inbox/list").anyOf[1].anyOf[0].properties.user_notifications.items.$ref, "#/components/schemas/InboxItemSummary");
});

test("HTPR-10906: every local reference resolves", () => {
  const references = [...JSON.stringify(spec).matchAll(/"\$ref":"#\/([^"]+)"/g)].map(([, pointer]) => pointer);
  for (const pointer of new Set(references)) {
    assert.ok(pointer.split("/").reduce((node, key) => node?.[key], spec), pointer);
  }
});

test("HTPR-10906: rate-limit headers are defined and referenced", () => {
  const names = ["X-RateLimit-Limit", "X-RateLimit-Remaining", "X-RateLimit-Reset"];
  assert.deepEqual(Object.keys(spec.components.headers), names);
  const replies = successes.filter(({ response }) => response.content);
  for (const { name, response } of [...replies, { name: "429", response: spec.components.responses.TooManyRequests }]) {
    for (const header of names) assert.equal(response.headers[header].$ref, `#/components/headers/${header}`, `${name} ${header}`);
  }
});

test("HTPR-10906: 503 is documented exactly on idempotent writes", () => {
  assert.ok(spec.components.responses.ServiceUnavailable.headers["Retry-After"]);
  for (const { name, operation } of operations) {
    const keyed = Boolean(operation.parameters?.some(({ $ref }) => $ref === "#/components/parameters/IdempotencyKey"));
    assert.equal(operation.responses["503"]?.$ref === "#/components/responses/ServiceUnavailable", keyed, name);
    assert.equal("503" in operation.responses, keyed, name);
  }
  assert.match(spec.paths["/api/mcp/feedback"].post.responses.default.description, /feedback/);
});

test("HTPR-10915: every published request body is typed and bodyless writes omit it", () => {
  const bare = operations.filter(({ operation }) => {
    const schema = operation.requestBody?.content["application/json"].schema;
    return schema && !schema.properties && !schema.anyOf;
  });
  assert.deepEqual(bare.map(({ name }) => name), []);
  assert.equal(spec.paths["/api/mcp/token/refresh"].post.requestBody, undefined);
  assert.deepEqual(bodyOf("post", "/api/mcp/agents/runs/{id}/stop").properties.status.enum, ["done", "stopped"]);
  assert.deepEqual(bodyOf("post", "/api/mcp/tasks/batch").properties.updates.items.required, ["task_id"]);
  const { minimum, maximum } = bodyOf("post", "/api/mcp/feedback").properties.status;
  assert.deepEqual([minimum, maximum], [100, 599]);
});

test("HTPR-10915: query parameters and operations read as plain language", () => {
  const undescribed = operations.flatMap(({ name, operation }) =>
    (operation.parameters ?? []).filter((parameter) => parameter.in === "query" && !parameter.description?.trim()).map((parameter) => `${name} ${parameter.name}`),
  );
  assert.deepEqual(undescribed, []);
  assert.deepEqual(operations.filter(({ operation }) => !operation.summary || /^(GET|POST|PUT|PATCH|DELETE) \//.test(operation.summary)).map(({ name }) => name), []);
  assert.equal(new Set(operations.map(({ operation }) => operation.summary)).size, operations.length);
});

test("HTPR-10915: core schemas carry examples made of declared fields", () => {
  for (const name of ["ProblemDetails", "TaskSummary", "ProjectSummary", "CommentSummary"]) {
    const { example, properties } = spec.components.schemas[name];
    assert.ok(example, name);
    for (const field of Object.keys(example)) assert.ok(properties[field], `${name} ${field}`);
  }
});

test("HTPR-10915: only the internal routes are marked internal", () => {
  const internal = Object.entries(spec.paths).filter(([, item]) => Object.values(item).some((operation) => operation["x-internal"])).map(([route]) => route);
  assert.deepEqual(internal, ["/api/mcp/cli-error", "/api/mcp/factory/{operation}", "/api/mcp/flags", "/api/mcp/flags/reviews", "/api/mcp/manager-leases"]);
});

test("HTPR-10999: every parameter, request body and 2xx JSON reply is documented with an example", () => {
  const resolve = (parameter) => (parameter.$ref ? spec.components.parameters[parameter.$ref.split("/").pop()] : parameter);
  const parameters = Object.entries(spec.paths).flatMap(([route, item]) =>
    [item, ...Object.values(item)].flatMap((owner) => (owner.parameters ?? []).map((parameter) => ({ label: `${route} ${resolve(parameter).name}`, ...resolve(parameter) }))),
  );
  assert.ok(parameters.length >= 250);
  assert.deepEqual(parameters.filter(({ description }) => !description?.trim()).map(({ label }) => label), []);
  assert.deepEqual(parameters.filter(({ content, example }) => (content?.["application/json"].example ?? example) === undefined).map(({ label }) => label), []);
  const json = operations.flatMap(({ name, operation }) =>
    [["body", operation.requestBody], ...Object.entries(operation.responses).filter(([status]) => status < "300")]
      .map(([part, holder]) => [`${name} ${part}`, holder?.content?.["application/json"]])
      .filter(([, media]) => media),
  );
  assert.ok(json.length >= 250);
  assert.deepEqual(json.filter(([, media]) => media.example === undefined).map(([label]) => label), []);
});

test("HTPR-11097: task replies are fully shaped and bare objects stay under the ceiling", async () => {
  const { BARE_OBJECT_CEILING, checkBareObjects } = await import("../scripts/openapi-generate.mjs");
  const { findBareObjects } = await import("../scripts/openapi-responses.mjs");
  const bare = findBareObjects(spec);
  assert.ok(BARE_OBJECT_CEILING <= 39);
  assert.ok(bare.length <= BARE_OBJECT_CEILING, bare.join("\n"));
  assert.deepEqual(bare.filter((location) => location.startsWith("/paths//api/mcp/tasks")), []);
  assert.deepEqual(findBareObjects({ plain: { type: "object" }, nullable: { type: ["object", "null"] }, shaped: { type: "object", properties: {} } }), ["/plain", "/nullable"]);
  const added = { ...spec, planted: Array.from({ length: BARE_OBJECT_CEILING - bare.length + 1 }, () => ({ type: "object" })) };
  assert.equal(checkBareObjects(spec), 0);
  assert.equal(checkBareObjects(added), 1);
});

test("HTPR-11097: task replies publish the fields handlers return", () => {
  const context = successOf("get", "/api/mcp/tasks/context").properties;
  assert.deepEqual(context.linkedPRs.items, { type: "string" });
  assert.equal(context.comments.items.$ref, "#/components/schemas/TaskContextComment");
  const { notFound } = successOf("post", "/api/mcp/tasks/batch").properties;
  assert.deepEqual(notFound.anyOf.map(({ items }) => items.type ?? items.$ref), ["integer", "string", "#/components/schemas/TaskIdentifier"]);
  assert.equal(successOf("post", "/api/mcp/tasks/create").anyOf[0].properties.agent.$ref, "#/components/schemas/AgentReference");
  assert.ok(spec.components.schemas.TaskRelationTarget.properties.status);
});

test("HTPR-11106: project, AI and hello replies are fully shaped", async () => {
  const { findBareObjects } = await import("../scripts/openapi-responses.mjs");
  const typed = /^\/paths\/\/api\/mcp\/(projects|ai|hello)\/|^\/components\/schemas\/(ProjectInstruction|Hello|Ai|Board)/;
  assert.deepEqual(findBareObjects(spec).filter((location) => typed.test(location)), []);
});

test("HTPR-11106: project, AI and hello replies publish the fields handlers return", () => {
  const { schemas } = spec.components;
  const usage = successOf("get", "/api/mcp/ai/usage").properties;
  assert.equal(usage.usage.$ref, "#/components/schemas/AiUsageTotals");
  assert.deepEqual(schemas.AiUsagePeriod.properties.startDate, { type: "string" });
  assert.deepEqual(schemas.AiUsageGroup.properties.key.anyOf.map(({ type }) => type), ["string", "integer", "null"]);
  assert.deepEqual(successOf("post", "/api/mcp/ai/task-writer").properties.title.type, ["string", "null"]);
  assert.ok(successOf("get", "/api/mcp/ai/models/status").properties.configuredReason);
  assert.ok(successOf("get", "/api/mcp/projects/{projectId}/github").properties.githubUnavailable);
  assert.deepEqual(schemas.BoardMember.properties.id.anyOf.map(({ type }) => type), ["integer", "string"]);
  assert.deepEqual(schemas.LabelReference.properties.id, { type: "string" });
  for (const method of ["get", "post"]) {
    const hello = successOf(method, "/api/mcp/hello").properties;
    assert.equal(hello.nextSteps.items.$ref, "#/components/schemas/HelloStep");
    assert.equal(hello.boards.items.$ref, "#/components/schemas/HelloBoard");
  }
});

function schemaNodes(node, location) {
  const { properties = {}, items, additionalProperties } = node;
  const children = [
    ...Object.entries(properties).map(([name, property]) => [property, `${location}.${name}`]),
    ...[items, additionalProperties].filter((child) => child && typeof child === "object").map((child) => [child, `${location}[]`]),
    ...["anyOf", "oneOf", "allOf"].flatMap((keyword) => (node[keyword] ?? []).map((variant, index) => [variant, `${location}<${index}>`])),
  ];
  return [{ node, location }, ...children.flatMap(([child, childLocation]) => schemaNodes(child, childLocation))];
}

const bodies = operations.flatMap(({ name, operation }) => {
  const schema = operation.requestBody?.content["application/json"].schema;
  return schema ? schemaNodes(schema, name) : [];
});

test("HTPR-11399: every request body property at every depth has a description", () => {
  const properties = bodies.flatMap(({ node, location }) => Object.entries(node.properties ?? {}).map(([name, property]) => ({ location: `${location}.${name}`, property })));
  assert.ok(properties.length >= 400, String(properties.length));
  assert.deepEqual(properties.filter(({ property }) => !property.description?.trim()).map(({ location }) => location), []);
});

test("HTPR-11399: every numeric input except free-form custom field values has a maximum", () => {
  const parameters = operations.flatMap(({ name, operation }) =>
    (operation.parameters ?? []).filter(({ $ref }) => !$ref).flatMap((parameter) => schemaNodes(parameter.schema ?? parameter.content["application/json"].schema, `${name} ?${parameter.name}`)),
  );
  const unbounded = [...bodies, ...parameters].filter(({ node }) =>
    [node.type].flat().some((type) => type === "integer" || type === "number") && !("maximum" in node) && !("enum" in node) && !("const" in node),
  );
  assert.deepEqual(unbounded.map(({ location }) => location), ["post /api/mcp/custom-fields/value.value"]);
});

test("HTPR-11399: the generator rejects undescribed and stale body fields", async () => {
  const { documentRequestSchema } = await import("../scripts/openapi-request-fields.mjs");
  const planted = { type: "object", properties: { rows: { type: "array", description: "Rows to add", items: { type: "object", properties: { undocumented_field: { type: "string" } } } } } };
  assert.throws(() => documentRequestSchema("POST /planted", planted), /"rows\.undocumented_field" needs a description/);
  assert.throws(() => documentRequestSchema("PATCH /api/mcp/drafts/[draft_id]", { type: "object", properties: {} }), /no body field "text"/);
});
