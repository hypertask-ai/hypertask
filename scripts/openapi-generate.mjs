#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

export const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"];
const BODY_METHODS = new Set(["POST", "PUT", "PATCH"]);
const DYNAMIC_SEGMENT = /^\[(\.\.\.)?([^\]]+)\]$/;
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
  429: ["TooManyRequests", "The caller exceeded its rate limit"],
  500: ["InternalServerError", "The server failed to handle the request"],
};
const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const byCodeUnit = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

export function nextRouteToOpenApiPath(route) {
  return route
    .split("/")
    .map((segment) => segment.replace(DYNAMIC_SEGMENT, (_, __, name) => `{${name}}`))
    .join("/");
}

function pathParameters(route) {
  return route.split("/").flatMap((segment) => {
    const match = DYNAMIC_SEGMENT.exec(segment);
    if (!match) return [];
    const description = match[1] ? "One or more slash-separated path segments" : undefined;
    return [{ name: match[2], in: "path", required: true, schema: { type: "string", description } }];
  });
}

export function extractRouteMethods(source) {
  const names = new Set();
  for (const [, name] of source.matchAll(/^export\s+(?:async\s+)?(?:function\*?|const|let|var)\s+([A-Z]+)\b/gm)) {
    names.add(name);
  }
  for (const [, list] of source.matchAll(/^export\s*(?:type\s+)?\{([^}]*)\}/gm)) {
    for (const item of list.split(",")) names.add(item.trim().split(/\s+as\s+/).pop());
  }
  return HTTP_METHODS.filter((method) => names.has(method));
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
      return { route, methods, sources: [source, ...operations.map((operation) => fs.readFileSync(operation, "utf8"))] };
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

function successResponses(handler, sources) {
  const statuses = [...new Set(Array.from(handler.matchAll(/\bstatus:\s*(20[0124])\b/g), ([, status]) => status))];
  const whole = sources.join("\n");
  if (statuses.length === 0 && /status:\s*404\b/.test(whole) && !/\.json\(|status:\s*2\d\d/.test(whole)) return {};
  const content = (status) => (status === "204" ? {} : { content: JSON_OBJECT });
  return Object.fromEntries((statuses.length > 0 ? statuses : ["200"]).map((status) => [status, { description: SUCCESS_RESPONSES[status], ...content(status) }]));
}

function buildOperation(method, route, job, sources) {
  const tag = job ? job.id : UNMAPPED_TAG.name;
  const operation = {
    operationId: operationId(method, route),
    summary: `${method} ${nextRouteToOpenApiPath(route)}`,
    description: job ? job.title : UNMAPPED_TAG.description,
    tags: [tag],
  };
  const handler = handlerSource(sources, method);
  if (BODY_METHODS.has(method) || JSON_BODY_READ.test(handler)) {
    operation.requestBody = { required: false, content: JSON_OBJECT };
  }
  operation.responses = {
    ...successResponses(handler, sources),
    ...Object.fromEntries(
      Object.entries(ERROR_RESPONSES).map(([status, [name]]) => [status, { $ref: `#/components/responses/${name}` }]),
    ),
  };
  return operation;
}

export function buildOpenApiSpec({ root = defaultRoot } = {}) {
  const contract = JSON.parse(fs.readFileSync(path.join(root, "config/parity/contract.json"), "utf8"));
  const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
  const jobFor = jobMatcher(contract);
  const usedTags = new Map();
  const paths = {};
  for (const { route, methods, sources } of discoverRoutes(root)) {
    const jobs = new Map(methods.map((method) => [method, jobFor(`${method} ${route}`)]));
    const fallbackJob = [...jobs.values()].find(Boolean);
    const item = {};
    const parameters = pathParameters(route);
    if (parameters.length > 0) item.parameters = parameters;
    for (const method of methods) {
      const job = jobs.get(method) ?? fallbackJob;
      const tag = job ? { name: job.id, description: job.title } : UNMAPPED_TAG;
      usedTags.set(tag.name, tag);
      item[method.toLowerCase()] = buildOperation(method, route, job, sources);
    }
    paths[nextRouteToOpenApiPath(route)] = item;
  }
  const sortedPaths = Object.fromEntries(Object.keys(paths).sort(byCodeUnit).map((key) => [key, paths[key]]));
  return {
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
        Error: { type: "object", properties: { error: { type: "string" } }, required: ["error"] },
      },
      responses: Object.fromEntries(
        Object.values(ERROR_RESPONSES).map(([name, description]) => [
          name,
          { description, content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
        ]),
      ),
    },
  };
}

export function renderOpenApiSpec(spec) {
  return `${JSON.stringify(spec, null, 2)}\n`;
}

export function summarize(spec) {
  const operations = Object.values(spec.paths).flatMap((item) =>
    Object.keys(item).filter((key) => HTTP_METHODS.includes(key.toUpperCase())),
  );
  return {
    openapi: spec.openapi,
    pathCount: Object.keys(spec.paths).length,
    operationCount: operations.length,
    tagCount: spec.tags.length,
  };
}

function driftReport(file, expected, actual) {
  const expectedLines = expected.split("\n");
  const actualLines = actual.split("\n");
  let line = 0;
  while (line < expectedLines.length && expectedLines[line] === actualLines[line]) line += 1;
  return [
    `OpenAPI drift: ${file} differs from the generated spec at line ${line + 1}.`,
    `  generated: ${JSON.stringify(expectedLines[line] ?? "<end of file>")}`,
    `  on disk:   ${JSON.stringify(actualLines[line] ?? "<end of file>")}`,
    `  lines: generated ${expectedLines.length}, on disk ${actualLines.length}`,
    `Regenerate with: node scripts/openapi-generate.mjs --out ${file}`,
  ].join("\n");
}

export function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      out: { type: "string" },
      check: { type: "string" },
      summary: { type: "boolean", default: false },
      root: { type: "string" },
    },
  });
  const spec = buildOpenApiSpec({ root: values.root ? path.resolve(values.root) : defaultRoot });
  const rendered = renderOpenApiSpec(spec);
  if (values.out) {
    fs.mkdirSync(path.dirname(path.resolve(values.out)), { recursive: true });
    fs.writeFileSync(values.out, rendered);
  }
  if (values.summary) process.stdout.write(`${JSON.stringify(summarize(spec))}\n`);
  if (!values.out && !values.check && !values.summary) process.stdout.write(rendered);
  if (!values.check) return 0;
  if (!fs.existsSync(values.check)) {
    process.stderr.write(`OpenAPI drift: ${values.check} does not exist.\n`);
    return 1;
  }
  const onDisk = fs.readFileSync(values.check, "utf8");
  if (onDisk === rendered) {
    process.stderr.write(`OpenAPI spec ${values.check} is up to date.\n`);
    return 0;
  }
  process.stderr.write(`${driftReport(values.check, rendered, onDisk)}\n`);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
