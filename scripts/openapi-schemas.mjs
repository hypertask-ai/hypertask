import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";
import { z } from "zod";

const HTTP_METHOD = /^(?:GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)$/;
const DECLARATION = /^(?=(?:export\s+)?(?:async\s+)?(?:const|let|function\*?|class|type|interface|enum)\s)/m;
const DECLARED_NAME = /^(?:export\s+)?(?:async\s+)?(?:const|let|function\*?|class|type|interface|enum)\s+([\w$]+)/;
const NAMED_LINK = /^(?:import|export)\s+(?:type\s+)?\{([^}]*)\}\s+from\s+["']([^"']+)["'];?/gm;
const QUERY_READ = /\b(?:searchParams|params|sp|source)\s*\.(?:get|getAll|has)\(\s*["']([\w.]+)["']/g;
const QUERY_HELPER_READ = /\w\(\s*searchParams,\s*["'](\w+)["'](?:,\s*\d+)?(?:,\s*\[([^\]]*)\])?/g;
const ROUTE_BODY_PARSE = /\b([\w$]+(?:\.[\w$]+)?)\.(?:safeParse|parse)\(\s*await\s+\w+\.json\(\)/;
const QUERY_SCHEMA_READ = /\breadQueryParams\(\s*(\w+)((?:\.\w+)*)\s*,/g;
const VALIDATORS = "src/lib/mcp-server/validations";
const REGISTRY = "src/lib/mcp/registry";
const IDEMPOTENCY_READ = /\.get\(\s*["']Idempotency-Key["']\s*\)/i;
const TASK_ID = ["common/task-identification", "createTaskIdentificationBaseSchema"];
const LIST_QUERY = ["common/listQuery", "listQueryToolSchema"];
const PAGE_NUMBERS = { limit: { type: "integer" }, offset: { type: "integer" } };
const QUERY_METHODS = new Set(["GET", "DELETE", "HEAD"]);

export const BODY_VALIDATORS = {
  "POST /api/mcp/comments": ["comment.validation", "AddCommentInputSchema"],
  "PATCH /api/mcp/comments/[comment_id]": ["comment.validation", "UpdateCommentInputSchema", "comment_id"],
  "POST /api/mcp/custom-fields/value": ["custom-field.validation", "SetCustomFieldValueInputSchema"],
  "POST /api/mcp/inbox/archive": ["inbox.validation", "InboxArchiveInputSchema"],
  "POST /api/mcp/inbox/move": ["inbox.validation", "MoveTaskToInboxInputSchema"],
  "POST /api/mcp/inbox/unarchive": ["inbox.validation", "InboxUnarchiveInputSchema"],
  "POST /api/mcp/pages/create": ["page.validation", "CreatePageInputSchema"],
  "POST /api/mcp/pages/update": ["page.validation", "UpdatePageInputSchema"],
  "PATCH /api/mcp/projects/[projectId]": ["project.validation", "RenameBoardInputSchema", "project_id"],
  "POST /api/mcp/tasks/archive": ["task.validation", "ArchiveTaskInputSchema"],
  "POST /api/mcp/tasks/create": ["task.validation", "CreateTaskInputSchema", "attachments"],
  "POST /api/mcp/tasks/delete": ["task.validation", "DeleteTaskInputSchema"],
  "POST /api/mcp/tasks/follow": ["task.validation", "FollowTaskInputSchema"],
  "POST /api/mcp/tasks/move": ["task.validation", "MoveTaskBetweenBoardsInputSchema"],
  "POST /api/mcp/tasks/share": ["task.validation", "ShareTaskInputSchema"],
  "POST /api/mcp/tasks/update": ["task.validation", "UpdateTaskInputSchema", "attachments"],
  "POST /api/mcp/tasks/waiting-on": ["task.validation", "SetTaskWaitingOnInputSchema"],
  "PATCH /api/mcp/user/profile": ["user.validation", "UpdateProfileInputSchema"],
  "POST /api/mcp/view": ["view.validation", "CreateViewInputSchema"],
  "PATCH /api/mcp/view/[viewId]": ["view.validation", "UpdateViewInputSchema", "viewId"],
};

export const QUERY_VALIDATORS = {
  "GET /api/mcp/comments": ["comment.validation", "GetCommentsInputSchema"],
  "GET /api/mcp/decisions": ["decision-request.validation", "DecisionRequestCrudInputSchema"],
  "GET /api/mcp/pages/get": ["page.validation", "GetPageInputSchema"],
  "GET /api/mcp/pages/versions": ["page.validation", "PageHistoryInputSchema"],
  "GET /api/mcp/projects": ["project.validation", "ListProjectsInputSchema"],
  "GET /api/mcp/projects/[projectId]/sections": ["project.validation", "ListSectionsInputSchema"],
  "GET /api/mcp/tasks": ["task.validation", "ListTasksInputSchema"],
  "GET /api/mcp/tasks/context": ["task.validation", "TaskContextInputSchema"],
  "GET /api/mcp/tasks/next": ["task.validation", "NextTasksInputSchema"],
  "GET /api/mcp/tasks/related": ["task.validation", "FindRelatedTasksInputSchema"],
  "GET /api/mcp/tasks/search": ["task.validation", "EnhancedSearchTasksInputSchema"],
  "GET /api/mcp/tasks/share": ["task.validation", "GetTaskShareInputSchema"],
  "GET /api/mcp/tasks/tree": ["task.validation", "GetTaskTreeInputSchema"],
  "GET /api/mcp/view": ["view.validation", "ListViewsInputSchema"],
};

const describeResponseNode = ({ zodSchema, jsonSchema }) => {
  if (zodSchema._zod.def.type === "custom") jsonSchema.type = "object";
};

export const operationKey = (method, route) => `${method} ${route.replace(/\[[^\]]+\]|\{[^}]+\}/g, "{}")}`;

function toJsonSchema(validator, options = {}) {
  const { $schema: _dialect, ...schema } = z.toJSONSchema(validator, { io: "input", unrepresentable: "any", reused: "inline", ...options });
  if (JSON.stringify(schema).includes('"#/')) throw new Error("A validator produced a local $ref that OpenAPI cannot resolve");
  return schema;
}

export function createSchemaReader(root) {
  const require = createRequire(path.join(root, "package.json"));
  const modules = new Map();
  let validators;

  function evaluate(contents, resolveDir) {
    const { outputFiles } = buildSync({
      stdin: { contents, resolveDir, loader: "ts" },
      ...{ absWorkingDir: root, tsconfig: path.join(root, "tsconfig.json"), logLevel: "silent" },
      ...{ bundle: true, format: "cjs", packages: "external", platform: "node", write: false },
    });
    const target = { exports: {} };
    compileFunction(outputFiles[0].text, ["module", "exports", "require", "process"])(target, target.exports, require, { env: {} });
    return target.exports;
  }

  function validatorSchema([file, name]) {
    if (!validators) {
      const bindings = [...Object.values(BODY_VALIDATORS), ...Object.values(QUERY_VALIDATORS), LIST_QUERY, TASK_ID];
      const keys = [...new Set(bindings.map(([from, exported]) => `${from}#${exported}`))];
      const lines = keys.map((key) => key.split("#")).map(([from, exported], index) => `export { ${exported} as v${index} } from "./${VALIDATORS}/${from}"`);
      const loaded = evaluate(lines.join("\n"), root);
      validators = new Map(keys.map((key, index) => [key, loaded[`v${index}`]]));
    }
    const validator = validators.get(`${file}#${name}`);
    if (!validator) throw new Error(`${VALIDATORS}/${file}.ts does not export ${name}`);
    return toJsonSchema(typeof validator === "function" ? validator() : validator);
  }

  function readResponseSchemas() {
    const files = fs.readdirSync(path.join(root, REGISTRY)).filter((file) => file.endsWith(".ts")).sort();
    const loaded = evaluate(files.map((file, index) => `export * as m${index} from "./${REGISTRY}/${path.basename(file, ".ts")}"`).join("\n"), root);
    const isRecord = (value) => Boolean(value) && typeof value === "object";
    const exported = files.flatMap((_, index) => Object.values(loaded[`m${index}`])).filter(isRecord);
    const operations = new Set(exported.flatMap((value) => [value, ...Object.values(value).filter(isRecord)]));
    const schemas = new Map();
    for (const { method, path: route, response } of operations) {
      if (typeof method !== "string" || typeof route !== "string" || !response) continue;
      const key = operationKey(method, route);
      schemas.set(key, [...(schemas.get(key) ?? []), toJsonSchema(response, { override: describeResponseNode })]);
    }
    return new Map([...schemas].map(([key, variants]) => [key, variants.length === 1 ? variants[0] : { anyOf: variants }]));
  }

  function readModule(file) {
    if (!modules.has(file)) {
      const source = fs.readFileSync(file, "utf8");
      const links = new Map();
      for (const [line, names, specifier] of source.matchAll(NAMED_LINK)) {
        for (const item of names.split(",").map((name) => name.trim().replace(/^type\s+/, "")).filter(Boolean)) {
          const [imported, local = imported] = item.split(/\s+as\s+/);
          links.set(local, { imported, specifier, line });
        }
      }
      const declarations = new Map(source.split(DECLARATION).map((text) => [DECLARED_NAME.exec(text)?.[1], text]));
      modules.set(file, { declarations, links });
    }
    return modules.get(file);
  }

  function resolveModule(from, specifier) {
    if (!/^(?:\.|@\/)/.test(specifier)) return undefined;
    const base = specifier.startsWith("@/") ? path.join(root, "src", specifier.slice(2)) : path.resolve(path.dirname(from), specifier);
    return [`${base}.ts`, path.join(base, "index.ts")].find((file) => fs.existsSync(file));
  }

  function closure(file, name, crossFiles, found = new Map()) {
    const { declarations, links } = readModule(file);
    const link = links.get(name);
    const text = declarations.get(name);
    const key = `${file}#${name}`;
    if (found.has(key)) return found;
    if (text) {
      found.set(key, { file, text });
      for (const [word] of text.matchAll(/[\w$]+/g)) {
        if (word !== name && !HTTP_METHOD.test(word) && (declarations.has(word) || links.has(word))) closure(file, word, crossFiles, found);
      }
    } else if (link && crossFiles) {
      const target = resolveModule(file, link.specifier);
      if (target?.startsWith(path.join(root, "src/lib/mcp") + path.sep)) closure(target, link.imported, crossFiles, found);
    } else if (link) found.set(key, { file, link: link.line });
    return found;
  }

  function routeSchema(file, expr) {
    const dot = expr.indexOf(".");
    const name = dot === -1 ? expr : expr.slice(0, dot);
    const tail = dot === -1 ? "" : expr.slice(dot);
    const { declarations, links } = readModule(file);
    if (!declarations.has(name)) {
      const link = links.get(name);
      if (!link) return undefined;
      const target = resolveModule(file, link.specifier);
      if (!target) return undefined;
      if (tail) {
        return toJsonSchema(evaluate(`import { ${link.imported} as __op } from ${JSON.stringify(target)}; export const schema = __op${tail};`, path.dirname(file)).schema);
      }
      return routeSchema(target, link.imported);
    }
    const source = fs.readFileSync(file, "utf8");
    const parts = [...closure(file, name, false).values()];
    const imports = new Set(parts.flatMap(({ link }) => link ?? []));
    const decls = parts.flatMap(({ text }) => text ? [{ pos: source.indexOf(text), text: text.replace(/^export\s+/, "") }] : [])
      .sort((a, b) => a.pos - b.pos)
      .map(({ text }) => text);
    const contents = [...imports, ...decls, `export const schema = ${name}${tail};`];
    return toJsonSchema(evaluate(contents.join("\n"), path.dirname(file)).schema);
  }

  function requestSchema(entry, parts) {
    for (const { file, text } of parts) {
      const name = ROUTE_BODY_PARSE.exec(text)?.[1];
      if (name) {
        const resolved = routeSchema(file, name);
        if (resolved) return resolved;
      }
    }
    const binding = BODY_VALIDATORS[entry];
    if (!binding) return undefined;
    const [, name, ...omitted] = binding;
    const { additionalProperties: _strict, ...schema } = validatorSchema(binding);
    const handler = parts.map(({ text }) => text).join("\n");
    const properties = Object.entries(schema.properties).filter(([key]) => key !== "id" && !omitted.includes(key));
    for (const [key] of properties) {
      if (!new RegExp(`\\b${key}\\b`).test(handler)) throw new Error(`${entry} never reads "${key}" from ${name}`);
    }
    const required = (schema.required ?? []).filter((key) => !omitted.includes(key));
    const typed = Object.fromEntries(properties.map(([key, { default: _default, ...property }]) => [key, property]));
    return { ...schema, properties: typed, required: required.length > 0 ? required : undefined };
  }

  function querySchema(file, text, name, member) {
    const taken = [...text.matchAll(/const \{([^}]*)\} = (\w+(?:\.\w+)*)/g)].find(([, names]) => new RegExp(`\\b${name}\\b`).test(names));
    return routeSchema(file, taken ? `${taken[2]}.${name}${member}` : `${name}${member}`);
  }

  function queryParameters(entry, parts) {
    const names = new Set();
    const parsed = {};
    for (const { file, text } of parts) {
      for (const [, name, member] of text.matchAll(QUERY_SCHEMA_READ)) Object.assign(parsed, querySchema(file, text, name, member).properties);
      for (const [, name] of text.matchAll(QUERY_READ)) names.add(name);
      for (const [, name, aliases = ""] of text.matchAll(QUERY_HELPER_READ)) [name, ...(aliases.match(/\w+/g) ?? [])].forEach((read) => names.add(read));
    }
    Object.keys(parsed).forEach((name) => names.add(name));
    if (names.size === 0) return [];
    const { id: _alias, ...taskId } = validatorSchema(TASK_ID).properties;
    const own = QUERY_VALIDATORS[entry] ? validatorSchema(QUERY_VALIDATORS[entry]).properties : {};
    const sources = [own, validatorSchema(LIST_QUERY).properties, taskId, PAGE_NUMBERS, parsed];
    return [...names].sort().map((name) => {
      const { default: _default, description, ...schema } = sources.find((properties) => properties[name])?.[name] ?? { type: "string" };
      const shape = schema.type === "object" ? { content: { "application/json": { schema } } } : { schema };
      return { name, in: "query", description, ...shape };
    });
  }

  return {
    responseSchemas: readResponseSchemas(),
    readOperation(file, method, entry) {
      const parts = [...closure(file, method, true).values()].filter(({ text }) => text);
      return {
        requestSchema: requestSchema(entry, parts),
        queryParameters: QUERY_METHODS.has(method) ? queryParameters(entry, parts) : [],
        acceptsIdempotencyKey: !QUERY_METHODS.has(method) && parts.some(({ text }) => IDEMPOTENCY_READ.test(text)),
      };
    },
  };
}
