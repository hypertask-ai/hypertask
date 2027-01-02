#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { documentPathParameter, REQUEST_EXAMPLES, SCHEMA_EXAMPLES, summarizeOperation, withExamples } from "./openapi-docs.mjs";
import { BODY_FIELDS, BODY_VALIDATORS, BODYLESS_WRITES, createSchemaReader, DECLARED_BODIES, isUntyped, operationKey, QUERY_VALIDATORS } from "./openapi-schemas.mjs";
import { documentRequestSchema, OPERATION_FIELD_DESCRIPTIONS } from "./openapi-request-fields.mjs";
import { createEntityComponents, declaredResponse, findBareObjects, RESPONSE_FIELDS } from "./openapi-responses.mjs";
import { extractRouteMethods, HTTP_METHODS, servedMethods } from "./route-methods.mjs";

export { extractRouteMethods };
export const SPEC_FILE = "src/generated/openapi.json";
export const ROUTES_FILE = "src/generated/mcp-routes.json";
export const BARE_OBJECT_CEILING = 39;
const INTERNAL_ROUTES = new Set(["/api/mcp/cli-error", "/api/mcp/factory/[operation]", "/api/mcp/flags", "/api/mcp/flags/reviews", "/api/mcp/manager-leases"]);
const BODY_METHODS = new Set(["POST", "PUT", "PATCH"]);
const DYNAMIC_SEGMENT = /^\[(\.\.\.)?([^\]]+)\]$/;
const CATCH_ALL_ROUTE = /\/\[\.\.\.[^\]]+\]$/;
const OWN_QUERY_CHECK = /\brejectUnknownQueryParams\(/;
const IGNORED_CLIENT_QUERY = {
  "/api/mcp/agents": ["project_id"],
  "/api/mcp/tasks/next": ["cursor"],
};
const OWN_BODY_CHECK = new Set([
  "assignees/assign", "comments", "custom-fields/value", "inbox/archive", "inbox/seen", "inbox/unarchive", "pages/create", "tasks/archive", "tasks/batch",
  "tasks/create", "tasks/delete", "tasks/follow", "tasks/lease/claim", "tasks/move", "tasks/session", "tasks/update", "tasks/waiting-on", "time/log",
].map((route) => `POST /api/mcp/${route}`));
const LOOSE_BODIES_WITH_FIXED_FIELDS = new Set(["tasks/evidence", "time/pause", "time/resume", "time/start", "time/status", "time/stop"].map((route) => `POST /api/mcp/${route}`));
const UNDOCUMENTED_BODY_FIELDS = {
  "POST /api/mcp/pages/update": ["id"],
  "POST /api/mcp/projects/{projectId}/members": ["projectId"],
  "POST /api/mcp/teams/{teamId}/boards": ["source_summary"],
  "POST /api/mcp/view": ["projectId", "board_empty_sections"],
  "PATCH /api/mcp/view/{viewId}": ["board_empty_sections"],
};
const JSON_OBJECT = { "application/json": { schema: { type: "object" } } };
const JSON_BODY_READ = /\b(?:request|req)\.json\(\)|readJsonBody|readMcpRouteJsonBody/;
const OPERATION_IMPORT = /from\s+["'](@\/lib\/mcp\/operations\/[^"']+)["']/g;
const SUCCESS_RESPONSES = { 200: "Successful response", 201: "Created", 202: "Accepted", 204: "No Content" };
const UNMAPPED_TAG = { name: "unmapped", description: "Routes without a canonical parity job" };
const ERROR_RESPONSES = {
  400: ["BadRequest", "The request is malformed or fails validation"],
  401: ["Unauthorized", "The bearer token is missing or invalid"],
  403: ["Forbidden", "The caller lacks access to this resource"],
  404: ["NotFound", "The resource does not exist"],
  409: ["Conflict", "The request conflicts with the current state of the resource"],
  422: ["UnprocessableContent", "The request is well formed but cannot be processed"],
  429: ["TooManyRequests", "The caller exceeded its rate limit"],
  500: ["InternalServerError", "The server failed to handle the request"],
};
const ERROR_SCHEMA = {
  type: "object",
  properties: {
    success: { const: false },
    error: { type: "string" },
    message: { type: "string" },
    code: { type: "string" },
    field: { type: "string" },
    allowed_values: { type: "array", items: { type: ["string", "number", "boolean", "null"] } },
  },
  anyOf: [{ required: ["error"] }, { required: ["message"] }],
};
const PROBLEM_SCHEMA = {
  type: "object",
  description: "RFC 9457 Problem Details with the legacy Hypertask error fields",
  properties: {
    type: { type: "string", format: "uri-reference" },
    title: { type: "string" },
    status: { type: "integer" },
    detail: { type: "string" },
    instance: { type: "string", format: "uri-reference" },
    ...ERROR_SCHEMA.properties,
  },
  required: ["type", "title", "status", "detail"],
};
const ERROR_CONTENT = {
  "application/problem+json": { schema: { $ref: "#/components/schemas/ProblemDetails" } },
  "application/json": { schema: { $ref: "#/components/schemas/Error" } },
};
const IDEMPOTENCY_KEY_PARAMETER = {
  name: "Idempotency-Key",
  in: "header",
  required: false,
  description: "Unique key for this write. A retry with the same key and body does not repeat the write.",
  schema: { type: "string", maxLength: 256 },
  example: "create-release-notes-2026-01-15",
};
const RETRY_AFTER = { "Retry-After": { description: "Seconds to wait before retrying", schema: { type: "integer" } } };
const RATE_LIMIT_HEADERS = {
  "X-RateLimit-Limit": { description: "Requests allowed per window, sent when the request was counted", schema: { type: "integer" } },
  "X-RateLimit-Remaining": { description: "Requests left in the current window", schema: { type: "integer" } },
  "X-RateLimit-Reset": { description: "Unix time in seconds when the window resets", schema: { type: "integer" } },
};
const RATE_LIMIT_REFS = Object.fromEntries(Object.keys(RATE_LIMIT_HEADERS).map((name) => [name, { $ref: `#/components/headers/${name}` }]));
const SERVICE_UNAVAILABLE = {
  description: "Duplicate protection is temporarily unavailable, so the write did not run (`idempotency_store_unavailable`). Retry with the same Idempotency-Key.",
  headers: RETRY_AFTER,
  content: ERROR_CONTENT,
};
const FEEDBACK_UNAVAILABLE = { description: "The feedback could not be filed right now, reported with status 503. Send it again later.", content: ERROR_CONTENT };
const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const byCodeUnit = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

export function nextRouteToOpenApiPath(route) {
  return route
    .split("/")
    .map((segment) => segment.replace(DYNAMIC_SEGMENT, (_, __, name) => `{${name}}`))
    .join("/");
}

function pathParameters(route) {
  return route.split("/").flatMap((segment, index, segments) => {
    const match = DYNAMIC_SEGMENT.exec(segment);
    if (!match) return [];
    const { description, example } = documentPathParameter(match[2], segments[index - 1]);
    return [{ name: match[2], in: "path", required: true, description, schema: { type: "string" }, example }];
  });
}

function walk(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(target) : [target];
  });
}

export function discoverRoutes(root = defaultRoot) {
  const base = path.join(root, "src/app/api/mcp");
  return walk(base)
    .filter((file) => path.basename(file) === "route.ts")
    .map((file) => {
      const relative = path.relative(base, path.dirname(file)).split(path.sep).join("/");
      const route = relative ? `/api/mcp/${relative}` : "/api/mcp";
      const source = fs.readFileSync(file, "utf8");
      const methods = extractRouteMethods(source);
      if (methods.length === 0) throw new Error(`No HTTP method export found in ${path.relative(root, file)}`);
      const operations = Array.from(source.matchAll(OPERATION_IMPORT), ([, spec]) => path.join(root, "src", `${spec.slice(2)}.ts`));
      return { route, file, methods, sources: [source, ...operations.map((operation) => fs.readFileSync(operation, "utf8"))] };
    })
    .sort((left, right) => byCodeUnit(left.route, right.route));
}

function jobMatcher(contract) {
  const jobs = contract.jobs.map((job) => ({
    job,
    patterns: (job.matches?.api ?? []).map((pattern) => new RegExp(pattern)),
  }));
  return (entry) => jobs.find(({ patterns }) => patterns.some((pattern) => pattern.test(entry)))?.job;
}

function operationId(method, route) {
  const words = route.replace(/^\/api\/mcp/, "").split(/[^A-Za-z0-9]+/).filter(Boolean);
  return [method.toLowerCase(), ...words].join("_");
}

function handlerSource(sources, method) {
  const start = new RegExp(`^export\\s+(?:async\\s+)?(?:function\\*?|const|let|var)\\s+${method}\\b`);
  return sources.flatMap((text) => text.split(/^(?=export\b)/m).filter((chunk) => start.test(chunk))).join("\n");
}

function successResponses(handler, sources, { statuses: declared, schema, content = schema ? { "application/json": { schema } } : JSON_OBJECT }) {
  const statuses = declared ?? [...new Set(Array.from(handler.matchAll(/\bstatus:\s*(20[0124])\b/g), ([, status]) => status))];
  const whole = sources.join("\n");
  if (statuses.length === 0 && /status:\s*404\b/.test(whole) && !/\.json\(|status:\s*2\d\d/.test(whole)) return {};
  const reply = (status) => (status === "204" ? {} : { headers: RATE_LIMIT_REFS, content });
  return Object.fromEntries((statuses.length > 0 ? statuses : ["200"]).map((status) => [status, { description: SUCCESS_RESPONSES[status], ...reply(status) }]));
}

function buildOperation(method, route, job, sources, { requestSchema, queryParameters, acceptsIdempotencyKey }, response) {
  const tag = job ? job.id : UNMAPPED_TAG.name;
  const operation = {
    operationId: operationId(method, route),
    summary: summarizeOperation(method, route),
    description: job ? job.title : UNMAPPED_TAG.description,
    tags: [tag],
    ...(INTERNAL_ROUTES.has(route) ? { "x-internal": true } : {}),
  };
  const parameters = acceptsIdempotencyKey ? [...queryParameters, { $ref: "#/components/parameters/IdempotencyKey" }] : queryParameters;
  if (parameters.length > 0) operation.parameters = parameters;
  const handler = handlerSource(sources, method);
  const entry = `${method} ${route}`;
  if (requestSchema) {
    operation.requestBody = { required: (requestSchema.anyOf ?? [requestSchema]).every(({ required }) => required?.length > 0), content: { "application/json": { schema: documentRequestSchema(entry, requestSchema), example: REQUEST_EXAMPLES[entry] } } };
  } else if (!BODYLESS_WRITES.has(entry) && (BODY_METHODS.has(method) || JSON_BODY_READ.test(handler))) {
    throw new Error(`${entry} has no request schema: add it to DECLARED_BODIES or BODYLESS_WRITES`);
  }
  operation.responses = {
    ...successResponses(handler, sources, response),
    ...Object.fromEntries(
      Object.entries(ERROR_RESPONSES).map(([status, [name]]) => [status, { $ref: `#/components/responses/${name}` }]),
    ),
    ...(acceptsIdempotencyKey ? { 503: { $ref: "#/components/responses/ServiceUnavailable" } } : {}),
    ...(entry === "POST /api/mcp/feedback" ? { default: FEEDBACK_UNAVAILABLE } : {}),
  };
  return operation;
}

export function buildOpenApiSpec({ root = defaultRoot } = {}) {
  const contract = JSON.parse(fs.readFileSync(path.join(root, "config/parity/contract.json"), "utf8"));
  const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
  const jobFor = jobMatcher(contract);
  const usedTags = new Map();
  const paths = {};
  const reader = createSchemaReader(root);
  const entities = createEntityComponents();
  const routes = discoverRoutes(root);
  const entries = new Set(routes.flatMap(({ route, methods }) => methods.map((method) => `${method} ${route}`)));
  for (const entry of Object.keys({ ...BODY_VALIDATORS, ...BODY_FIELDS, ...DECLARED_BODIES, ...QUERY_VALIDATORS, ...RESPONSE_FIELDS, ...REQUEST_EXAMPLES, ...OPERATION_FIELD_DESCRIPTIONS }).concat(...BODYLESS_WRITES)) {
    if (!entries.has(entry)) throw new Error(`No route serves the mapped operation ${entry}`);
  }
  const served = new Set(routes.flatMap(({ route, methods }) => methods.map((method) => operationKey(method, route))));
  for (const key of reader.responseSchemas.keys()) {
    if (!served.has(key)) throw new Error(`No route serves the registry operation ${key}`);
  }
  for (const { route, file, methods, sources } of routes.filter((entry) => !CATCH_ALL_ROUTE.test(entry.route))) {
    const jobs = new Map(methods.map((method) => [method, jobFor(`${method} ${route}`)]));
    const fallbackJob = [...jobs.values()].find(Boolean);
    const item = {};
    const parameters = pathParameters(route);
    if (parameters.length > 0) item.parameters = parameters;
    for (const method of methods) {
      const job = jobs.get(method) ?? fallbackJob;
      const tag = job ? { name: job.id, description: job.title } : UNMAPPED_TAG;
      usedTags.set(tag.name, tag);
      const entry = `${method} ${route}`;
      const registered = reader.responseSchemas.get(operationKey(method, route));
      const response = registered ? { schema: entities.linkEntities(registered) } : declaredResponse(entry);
      item[method.toLowerCase()] = buildOperation(method, route, job, sources, reader.readOperation(file, method, entry), response);
    }
    paths[nextRouteToOpenApiPath(route)] = item;
  }
  const sortedPaths = Object.fromEntries(Object.keys(paths).sort(byCodeUnit).map((key) => [key, paths[key]]));
  return withExamples({
    openapi: "3.1.0",
    info: {
      title: "Hypertask REST API",
      version,
      description: `Generated from src/app/api/mcp routes and ${contract.title}.`,
    },
    servers: [{ url: "https://app.hypertask.ai" }],
    security: [{ bearerAuth: [] }],
    tags: [...usedTags.values()].sort((left, right) => byCodeUnit(left.name, right.name)),
    paths: sortedPaths,
    components: {
      securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } },
      schemas: {
        Error: ERROR_SCHEMA,
        ProblemDetails: { ...PROBLEM_SCHEMA, example: SCHEMA_EXAMPLES.ProblemDetails },
        ...Object.fromEntries(Object.entries(entities.schemas).sort(([left], [right]) => byCodeUnit(left, right)).map(([name, schema]) => [name, { ...schema, example: SCHEMA_EXAMPLES[name] }])),
      },
      headers: RATE_LIMIT_HEADERS,
      parameters: { IdempotencyKey: IDEMPOTENCY_KEY_PARAMETER },
      responses: {
        ...Object.fromEntries(
          Object.entries(ERROR_RESPONSES).map(([status, [name, description]]) => [
            name,
            { description, ...(status === "429" ? { headers: { ...RETRY_AFTER, ...RATE_LIMIT_REFS } } : {}), content: ERROR_CONTENT },
          ]),
        ),
        ServiceUnavailable: SERVICE_UNAVAILABLE,
      },
    },
  });
}

function acceptedBodyFields(template, item = {}) {
  const bodies = Object.entries(item).flatMap(([verb, operation]) => {
    const method = verb.toUpperCase();
    const entry = `${method} ${template}`;
    const schema = operation.requestBody?.content["application/json"].schema;
    if (!schema || !BODY_METHODS.has(method) || operation["x-internal"] || OWN_BODY_CHECK.has(entry)) return [];
    const variants = schema.anyOf ?? [schema];
    const ignoresUnknownFields = variants.every(({ additionalProperties }) => additionalProperties === undefined);
    if (!ignoresUnknownFields && !LOOSE_BODIES_WITH_FIXED_FIELDS.has(entry)) return [];
    const documented = variants.flatMap(({ properties }) => Object.keys(properties ?? {}));
    return [[method, [...new Set([...documented, ...(UNDOCUMENTED_BODY_FIELDS[entry] ?? [])])]]];
  });
  return bodies.length > 0 ? { body: Object.fromEntries(bodies) } : {};
}

export function buildRouteTable(spec, { root = defaultRoot } = {}) {
  const queryOf = (operation) => (operation.parameters ?? []).filter((parameter) => parameter.in === "query");
  const filterKeys = new Set(
    Object.values(spec.paths)
      .flatMap((item) => (item.get ? queryOf(item.get) : []))
      .filter(({ name }) => name === "filter")
      .flatMap(({ content }) => Object.keys(content["application/json"].schema.properties)),
  );
  const routes = discoverRoutes(root).filter(({ route }) => !CATCH_ALL_ROUTE.test(route));
  return Object.fromEntries(
    routes
      .map(({ route, sources }) => {
        const template = nextRouteToOpenApiPath(route);
        const methods = servedMethods(sources[0]);
        const body = acceptedBodyFields(template, spec.paths[template]);
        if (!methods.includes("GET") || sources.some((source) => OWN_QUERY_CHECK.test(source))) return [template, { methods, ...body }];
        const names = queryOf(spec.paths[template]?.get ?? {}).map(({ name }) => name);
        const dotted = names.includes("filter") ? Array.from(filterKeys, (key) => `filter.${key}`) : [];
        return [template, { methods, query: [...names, ...dotted, ...(IGNORED_CLIENT_QUERY[template] ?? [])], ...body }];
      })
      .sort(([left], [right]) => byCodeUnit(left, right)),
  );
}

export function renderRouteTable(table) {
  const entries = Object.entries(table).map(([template, route]) => `  ${JSON.stringify(template)}: ${JSON.stringify(route)}`);
  return `{\n${entries.join(",\n")}\n}\n`;
}

export function renderOpenApiSpec(spec) {
  return `${JSON.stringify(spec, null, 2)}\n`;
}

function countPropertyBlocks(node) {
  if (!node || typeof node !== "object") return 0;
  const own = node.properties && typeof node.properties === "object" && !Array.isArray(node.properties) ? 1 : 0;
  return Object.values(node).reduce((total, child) => total + countPropertyBlocks(child), own);
}

function hasTypedBody({ requestBody }) {
  const schema = requestBody?.content["application/json"].schema;
  return Boolean(schema) && (schema.anyOf ?? [schema]).every(({ properties }) => Object.values(properties ?? {}).some((property) => !isUntyped(property)));
}

export function summarize(spec) {
  const operations = Object.values(spec.paths).flatMap((item) =>
    Object.entries(item).filter(([key]) => HTTP_METHODS.includes(key.toUpperCase())).map(([, operation]) => operation),
  );
  const writes = Object.values(spec.paths).flatMap((item) => ["post", "put", "patch"].flatMap((method) => item[method] ?? []));
  return {
    openapi: spec.openapi,
    pathCount: Object.keys(spec.paths).length,
    operationCount: operations.length,
    tagCount: spec.tags.length,
    propertyBlockCount: countPropertyBlocks(spec),
    queryParameterCount: operations.flatMap(({ parameters = [] }) => parameters).filter((parameter) => parameter.in === "query").length,
    typedBodyCount: operations.filter(hasTypedBody).length,
    untypedWriteCount: writes.filter((operation) => !hasTypedBody(operation)).length,
    typedResponseCount: operations.filter(({ responses }) => Object.entries(responses).some(([status, { content }]) => {
      const schema = content?.["application/json"]?.schema;
      return status < "300" && Boolean(schema?.properties ?? schema?.anyOf ?? schema?.$ref);
    })).length,
  };
}

function driftReport(file, expected, actual, regenerated) {
  const expectedLines = expected.split("\n");
  const actualLines = actual.split("\n");
  let line = 0;
  while (line < expectedLines.length && expectedLines[line] === actualLines[line]) line += 1;
  return [
    `OpenAPI drift: ${file} differs from the generated spec at line ${line + 1}.`,
    `  generated: ${JSON.stringify(expectedLines[line] ?? "<end of file>")}`,
    `  on disk:   ${JSON.stringify(actualLines[line] ?? "<end of file>")}`,
    `  lines: generated ${expectedLines.length}, on disk ${actualLines.length}`,
    `Regenerate with: node scripts/openapi-generate.mjs --out ${regenerated}`,
  ].join("\n");
}

function checkFile(file, expected, regenerated) {
  if (!fs.existsSync(file)) {
    process.stderr.write(`OpenAPI drift: ${file} does not exist.\n`);
    return 1;
  }
  const onDisk = fs.readFileSync(file, "utf8");
  if (onDisk === expected) {
    process.stderr.write(`OpenAPI spec ${file} is up to date.\n`);
    return 0;
  }
  process.stderr.write(`${driftReport(file, expected, onDisk, regenerated)}\n`);
  return 1;
}

export function checkBareObjects(spec, ceiling = BARE_OBJECT_CEILING) {
  const bare = findBareObjects(spec);
  if (bare.length <= ceiling) return 0;
  process.stderr.write([
    `OpenAPI bare objects: ${bare.length} schemas are {type: "object"} without a shape, above the ceiling of ${ceiling}.`,
    "Declare the fields of the new one. Never raise BARE_OBJECT_CEILING.",
    ...bare.map((location) => `  ${location}`),
  ].join("\n") + "\n");
  return 1;
}

export function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      out: { type: "string" },
      check: { type: "boolean", default: false },
      summary: { type: "boolean", default: false },
      root: { type: "string" },
    },
  });
  const root = values.root ? path.resolve(values.root) : defaultRoot;
  const spec = buildOpenApiSpec({ root });
  const rendered = renderOpenApiSpec(spec);
  if (values.out) {
    fs.mkdirSync(path.dirname(path.resolve(values.out)), { recursive: true });
    fs.writeFileSync(values.out, rendered);
    if (path.resolve(values.out) === path.join(root, SPEC_FILE)) fs.writeFileSync(path.join(root, ROUTES_FILE), renderRouteTable(buildRouteTable(spec, { root })));
  }
  if (values.summary) process.stdout.write(`${JSON.stringify(summarize(spec))}\n`);
  if (!values.out && !values.check && !values.summary) process.stdout.write(rendered);
  if (!values.check) return 0;
  const specFile = path.join(root, SPEC_FILE);
  const checks = positionals[0] ? [[positionals[0], rendered]] : [
    [path.relative(process.cwd(), specFile), rendered],
    [path.relative(process.cwd(), path.join(root, ROUTES_FILE)), renderRouteTable(buildRouteTable(spec, { root }))],
  ];
  const regenerated = positionals[0] ?? path.relative(process.cwd(), specFile);
  return Math.max(checkBareObjects(spec), ...checks.map(([file, expected]) => checkFile(file, expected, regenerated)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
