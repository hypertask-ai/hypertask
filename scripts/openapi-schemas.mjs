import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";
import { z } from "zod";
import { describeQueryParameter } from "./openapi-docs.mjs";

const HTTP_METHOD = /^(?:GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)$/;
const DECLARATION = /^(?=(?:export\s+)?(?:async\s+)?(?:const|let|function\*?|class|type|interface|enum)\s)/m;
const DECLARED_NAME = /^(?:export\s+)?(?:async\s+)?(?:const|let|function\*?|class|type|interface|enum)\s+([\w$]+)/;
const NAMED_LINK = /^(?:import|export)\s+(?:type\s+)?\{([^}]*)\}\s+from\s+["']([^"']+)["'];?/gm;
const QUERY_READ = /\b(?:searchParams|params|sp|source)\s*\.(?:get|getAll|has)\(\s*["']([\w.]+)["']/g;
const QUERY_HELPER_READ = /\w\(\s*searchParams,\s*["'](\w+)["'](?:,\s*\d+)?(?:,\s*\[([^\]]*)\])?/g;
const ROUTE_BODY_PARSE = /\b([\w$]+(?:\.[\w$]+)?)\.(?:safeParse|parse)\(\s*await\s+\w+\.json\(\)/;
const BODY_VARIABLE_PARSE = /\b([\w$]+)\.(?:safeParse|parse)\(\s*(?:body|rawBody)\s*\)/;
const QUERY_SCHEMA_READ = /\breadQueryParams\(\s*(\w+)((?:\.\w+)*)\s*,/g;
const OPERATION_QUERY_SCHEMA = /\bquery\s*:\s*\{\s*schema\s*:\s*(\w+)((?:\.\w+)*)\b/g;
const VALIDATORS = "src/lib/mcp-server/validations";
const REGISTRY = "src/lib/mcp/registry";
const IDEMPOTENCY_READ = /\.get\(\s*["']Idempotency-Key["']\s*\)/i;
const TASK_ID = ["common/task-identification", "createTaskIdentificationBaseSchema"];
const LIST_QUERY = ["common/listQuery", "listQueryToolSchema"];
const QUERY_METHODS = new Set(["GET", "DELETE", "HEAD"]);
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH"]);
const TASK_REFERENCE = ["task_id", "ticket_number", "unique_index", "project_id"];
const RELATION_ENDS = ["source", "target"].flatMap((end) => TASK_REFERENCE.map((field) => `${end}_${field}`));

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

export const BODY_FIELDS = {
  "POST /api/mcp/admin/agents": { from: ["management.validation", "CreateAgentInputSchema"], required: ["display_name"], optional: ["project_ids", "role"] },
  "POST /api/mcp/agents/create": { from: ["management.validation", "CreateAgentInputSchema"], required: ["display_name"], optional: ["project_ids", "role"] },
  "POST /api/mcp/agents/revoke": { from: ["management.validation", "RevokeAgentInputSchema"], required: ["agent_id"] },
  "POST /api/mcp/agents/rotate-token": { from: ["management.validation", "RevokeAgentInputSchema"], required: ["agent_id"] },
  "POST /api/mcp/assignees/assign": { from: ["task.validation", "AssignUserInputSchema"], optional: [...TASK_REFERENCE, "intent", "user_id", "agent_id", "assign_self"] },
  "POST /api/mcp/inbox/seen": { from: ["inbox.validation", "InboxArchiveInputSchema"], required: ["notification_ids"] },
  "POST /api/mcp/pages/archive": { from: ["page.validation", "GetPageInputSchema"], optional: ["id", "page_id"] },
  "POST /api/mcp/pages/restore": { from: ["page.validation", "PageHistoryInputSchema"], required: ["version_id"], optional: ["id", "page_id"] },
  "POST /api/mcp/projects/archive": { from: ["project.validation", "ProjectAdminInputSchema"], required: ["project_id"], optional: ["status"] },
  "POST /api/mcp/projects/[projectId]/members": { from: ["project.validation", "ProjectAdminInputSchema"], required: ["userToAdd"] },
  "PUT /api/mcp/projects/[projectId]/playbook": { from: ["project.validation", "BoardConfigInputSchema"], optional: ["definition_of_done", "working_rules", "notes"] },
  "PATCH /api/mcp/projects/[projectId]/sections/[sectionId]": { from: ["project.validation", "SectionCrudInputSchema"], optional: ["title", "move_after_section_id", "is_done", "auto_assign"] },
  "POST /api/mcp/reports/create": { from: ["report.validation", "ReportCrudInputSchema"], required: ["project_id", "slug", "title", "body_html"], optional: ["description"] },
  "POST /api/mcp/reports/update": { from: ["report.validation", "ReportCrudInputSchema"], required: ["project_id", "slug"], optional: ["title", "description", "body_html"] },
  "POST /api/mcp/tasks/description-restore": { from: ["task.validation", "TaskDescriptionHistoryInputSchema"], required: ["version_id"], optional: TASK_REFERENCE },
  "POST /api/mcp/tasks/related": { from: ["task.validation", "FindRelatedTasksInputSchema"], optional: [...TASK_REFERENCE, "text", "limit"] },
  "POST /api/mcp/tasks/relations": { from: ["task.validation", "LinkTasksInputSchema"], required: ["relation_type"], optional: [...RELATION_ENDS, "project_id"] },
  "DELETE /api/mcp/tasks/relations": { from: ["task.validation", "LinkTasksInputSchema"], optional: [...RELATION_ENDS, "project_id"] },
  "POST /api/mcp/teams/[teamId]/boards": { from: ["project.validation", "CreateBoardInputSchema"], required: ["title", "sections"], optional: ["description", "labels", "tasks"] },
};

const positiveId = z.number().int().positive();
const sessionTitle = z.string().min(1).max(120);

export const DECLARED_BODIES = {
  "POST /api/mcp/agents/runs/[id]/stop": z.strictObject({ status: z.enum(["done", "stopped"]).optional().describe("Final status of the run. Defaults to stopped.") }),
  "POST /api/mcp/agents/[agentId]": z.strictObject({
    taskId: positiveId, source: z.literal("runtime"), title: z.string().min(1).max(250).nullish(), projectId: positiveId.nullish(), boardNumber: positiveId.nullish(),
  }),
  "PATCH /api/mcp/agents/[agentId]": z.object({
    display_name: z.string().min(1).max(60).optional(),
    picture: z.object({ content_type: z.enum(["image/png", "image/jpeg", "image/gif", "image/webp"]), data: z.string().describe("Raw base64 image data") }).optional(),
    archived: z.boolean().optional(),
    revoked: z.literal(false).optional().describe("Send false to switch the agent back on"),
    visibility: z.enum(["PRIVATE", "TEAM"]).optional().describe("Must be the only field in the body"),
    add_project_ids: z.array(positiveId).optional(),
    remove_project_ids: z.array(positiveId).optional(),
  }),
  "POST /api/mcp/ai/sessions": z.object({ id: z.guid(), title: sessionTitle.optional(), project_id: positiveId.nullish() }),
  "PATCH /api/mcp/ai/sessions/[sessionId]": z.object({ title: sessionTitle }),
  "POST /api/mcp/comments/[comment_id]/reactions": z.object({ emoji: z.string().min(1).describe("1 to 8 non-alphanumeric Unicode characters"), active: z.boolean().describe("True adds the reaction, false removes it") }),
  "PATCH /api/mcp/flags": z.object({
    key: z.string(), mode: z.enum(["OWNER_ONLY", "OWNER_AND_QA", "EVERYONE", "OFF"]), reason: z.string().max(500).optional(), failure: z.string().max(300).optional(),
    qaPass: z.string().max(500).optional(), ownerRequest: z.object({ source: z.string(), quote: z.string().max(1000), requestedAt: z.iso.datetime({ offset: true }) }).optional(),
  }),
  "POST /api/mcp/flags/reviews": z.object({
    key: z.string(), mode: z.literal("EVERYONE"), aiReviewUrl: z.string(), independentReview: z.string().max(300), liveQaUrl: z.string(), inboxCycle: z.literal("passed"),
  }),
  "POST /api/mcp/manager-leases": z.object({
    action: z.enum(["take", "renew", "release", "handoff", "status"]), operationId: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/).optional(),
    session: z.string().optional(), grant: z.string().optional(), grantHash: z.string().optional(), ttlMinutes: z.number().int().min(1).max(240).optional(),
  }),
  "PUT /api/mcp/projects/[projectId]/github": z.object({
    repositoryIds: z.array(z.string().regex(/^[1-9][0-9]{0,19}$/)).max(50), version: z.string().min(1).max(256).describe("The version returned by the matching GET"),
  }),
  "POST /api/mcp/tasks/card-actions": z.object({ task_id: positiveId, project_id: positiveId, action: z.enum(["star", "inbox"]), active: z.boolean() }),
  "POST /api/mcp/time/delete": z.object({ entry_id: positiveId }),
  "POST /api/mcp/time/update": z.object({
    entry_id: positiveId, minutes: z.number().int().min(1).max(1440).optional(), date: z.iso.date().optional(), note: z.string().optional(), timezone_offset_minutes: z.number().int().min(-840).max(840).optional(),
  }),
};

export const BODYLESS_WRITES = new Set([
  "POST /api/mcp/admin/agents/[agentId]/token", "POST /api/mcp/agents/[agentId]/archive", "POST /api/mcp/chat/rooms/messages/[messageId]/handled",
  "POST /api/mcp/drafts/[draft_id]/publish", "POST /api/mcp/factory/[operation]", "POST /api/mcp/hello", "POST /api/mcp/token",
  "POST /api/mcp/token/refresh", "POST /api/mcp/view/[viewId]/apply", "POST /api/mcp/webhooks/[id]/test",
]);

const REGISTRY_BODIES = {
  "PATCH /api/mcp/decisions/{}": { required: ["action"] },
  "POST /api/mcp/webhooks": { passthrough: ["url", "project_id", "events", "active", "delivery_id", "auth_header_name", "auth_header_value", "bearer_secret", "clear_auth_header"] },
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

const DATABASE_INT_MAX = 2_147_483_647;
const DATABASE_INT_MIN = -2_147_483_648;
const PAGE_NUMBERS = { limit: { type: "integer", maximum: 100 }, offset: { type: "integer", maximum: DATABASE_INT_MAX } };
const DATABASE_ID = { type: "integer", minimum: 1, maximum: DATABASE_INT_MAX };
const ISO_MOMENT = { anyOf: [{ type: "string", format: "date" }, { type: "string", format: "date-time" }] };
const ENTRY_QUERY_FIELDS = {
  "GET /api/mcp/ai/sessions": { offset: { type: "integer", maximum: 10_000 } },
  "GET /api/mcp/inbox/list": {
    project: { ...DATABASE_ID, description: "Alias of project_id" },
    projectId: { ...DATABASE_ID, description: "Alias of project_id" },
    user_id: DATABASE_ID,
    state: { type: "string", enum: ["all", "unread", "read", "waiting", "answered", "no-question"], description: "Match items in this state. Without waiting_on: all, unread, read or waiting. With waiting_on: waiting, answered or no-question" },
  },
  "GET /api/mcp/time/report": {
    board: DATABASE_ID,
    from: { ...ISO_MOMENT, description: "Start of the date range, inclusive, as an ISO 8601 date or datetime" },
    to: { ...ISO_MOMENT, description: "End of the date range, inclusive, as an ISO 8601 date or datetime" },
    running: { type: "boolean" },
    user: { anyOf: [DATABASE_ID, { type: "string", const: "me" }] },
  },
};
const DRY_RUN = { dry_run: { default: false, description: "Check the request and preview the result without saving anything", type: "boolean" } };
const EXTRA_BODY_FIELDS = { "POST /api/mcp/comments": DRY_RUN, "POST /api/mcp/tasks/create": DRY_RUN, "POST /api/mcp/tasks/update": { ...DRY_RUN, section_id: { ...DATABASE_ID, description: "Alias of sectionId" } } };
const SCHEMA_KEYWORD = new Set(["items", "anyOf", "oneOf", "allOf"]);

function capIntegerBounds(node) {
  if (Array.isArray(node)) return node.map(capIntegerBounds);
  if (!node || typeof node !== "object") return node;
  const capped = Object.fromEntries(Object.entries(node).map(([key, child]) => {
    if (key === "properties") return [key, Object.fromEntries(Object.entries(child).map(([name, property]) => [name, capIntegerBounds(property)]))];
    return [key, SCHEMA_KEYWORD.has(key) ? capIntegerBounds(child) : child];
  }));
  if (capped.type !== "integer") return capped;
  return {
    ...capped,
    ...(capped.minimum === Number.MIN_SAFE_INTEGER ? { minimum: DATABASE_INT_MIN } : {}),
    ...(capped.maximum === Number.MAX_SAFE_INTEGER ? { maximum: DATABASE_INT_MAX } : {}),
  };
}

function toJsonSchema(validator, options = {}) {
  const { $schema: _dialect, ...schema } = z.toJSONSchema(validator, { io: "input", unrepresentable: "any", reused: "inline", ...options });
  if (JSON.stringify(schema).includes('"#/')) throw new Error("A validator produced a local $ref that OpenAPI cannot resolve");
  return capIntegerBounds(schema);
}

const withoutDefaults = (properties) => Object.fromEntries(Object.entries(properties).map(([key, { default: _default, ...property }]) => [key, property]));

const combine = (variants) => (variants.length === 1 ? variants[0] : { anyOf: variants });

function requiredFields(validator) {
  const { shape } = validator.shape ? validator : validator.in;
  return Object.keys(shape).filter((key) => !shape[key].safeParse(undefined).success);
}

export function isUntyped({ default: _default, description: _description, ...schema }) {
  return Object.keys(schema).length === 0 || (schema.type === "array" && isUntyped(schema.items ?? {}));
}

function assertHandlerReads(entry, name, keys, parts) {
  const handler = parts.map(({ text }) => text).join("\n");
  for (const key of keys) {
    if (!new RegExp(`\\b${key}\\b`).test(handler)) throw new Error(`${entry} never reads "${key}" from ${name}`);
  }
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
      const bindings = [...Object.values(BODY_VALIDATORS), ...Object.values(BODY_FIELDS).map(({ from }) => from), ...Object.values(QUERY_VALIDATORS), LIST_QUERY, TASK_ID];
      const keys = [...new Set(bindings.map(([from, exported]) => `${from}#${exported}`))];
      const lines = keys.map((key) => key.split("#")).map(([from, exported], index) => `export { ${exported} as v${index} } from "./${VALIDATORS}/${from}"`);
      const loaded = evaluate(lines.join("\n"), root);
      validators = new Map(keys.map((key, index) => [key, loaded[`v${index}`]]));
    }
    const validator = validators.get(`${file}#${name}`);
    if (!validator) throw new Error(`${VALIDATORS}/${file}.ts does not export ${name}`);
    return toJsonSchema(typeof validator === "function" ? validator() : validator);
  }

  function registryRequest({ request, requestExtraFields = {}, restTask, restRequest }, key) {
    const { required, passthrough = [] } = REGISTRY_BODIES[key] ?? {};
    const validators = [restTask, restRequest].filter(Boolean);
    const parsed = validators.map((validator) => toJsonSchema(validator));
    const requested = request ? toJsonSchema(request).properties : {};
    const documented = { ...validatorSchema(TASK_ID).properties, ...toJsonSchema(z.object(requestExtraFields)).properties, ...requested };
    const extra = Object.fromEntries(passthrough.filter((name) => requested[name]).map((name) => [name, requested[name]]));
    const properties = Object.entries(Object.assign({}, ...parsed.map((schema) => schema.properties), extra))
      .map(([name, property]) => [name, isUntyped(property) ? documented[name] ?? property : property]);
    const needed = required ?? validators.flatMap(requiredFields);
    return { ...Object.assign({}, ...parsed), properties: withoutDefaults(Object.fromEntries(properties)), required: needed.length > 0 ? needed : undefined };
  }

  function readRegistry() {
    const files = fs.readdirSync(path.join(root, REGISTRY)).filter((file) => file.endsWith(".ts")).sort();
    const loaded = evaluate(files.map((file, index) => `export * as m${index} from "./${REGISTRY}/${path.basename(file, ".ts")}"`).join("\n"), root);
    const isRecord = (value) => Boolean(value) && typeof value === "object";
    const exported = files.flatMap((_, index) => Object.values(loaded[`m${index}`])).filter(isRecord);
    const operations = new Set(exported.flatMap((value) => [value, ...Object.values(value).filter(isRecord)]));
    const responses = new Map();
    const requests = new Map();
    const add = (schemas, key, schema) => schemas.set(key, [...(schemas.get(key) ?? []), schema]);
    for (const operation of operations) {
      const { method, path: route, response, restRequest } = operation;
      if (typeof method !== "string" || typeof route !== "string") continue;
      const key = operationKey(method, route);
      if (response) add(responses, key, toJsonSchema(response, { override: describeResponseNode }));
      if (restRequest && WRITE_METHODS.has(method)) add(requests, key, registryRequest(operation, key));
    }
    const combined = (schemas) => new Map([...schemas].map(([key, variants]) => [key, combine(variants)]));
    return { responses: combined(responses), requests: combined(requests) };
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

  function parsedSchema(parts, pattern) {
    for (const { file, text } of parts) {
      const name = pattern.exec(text)?.[1];
      const resolved = name && routeSchema(file, name);
      if (resolved) return resolved;
    }
    return undefined;
  }

  function localSchema(parts) {
    const schema = parsedSchema(parts, BODY_VARIABLE_PARSE);
    if (!schema?.properties) return schema;
    const taskId = validatorSchema(TASK_ID).properties;
    const properties = Object.entries(schema.properties).map(([key, property]) => [key, isUntyped(property) ? taskId[key] ?? property : property]);
    return { ...schema, properties: Object.fromEntries(properties) };
  }

  function boundSchema(entry, parts) {
    const binding = BODY_VALIDATORS[entry];
    if (!binding) return undefined;
    const [, name, ...omitted] = binding;
    const { additionalProperties: _strict, ...schema } = validatorSchema(binding);
    const properties = Object.fromEntries(Object.entries(schema.properties).filter(([key]) => key !== "id" && !omitted.includes(key)));
    assertHandlerReads(entry, name, Object.keys(properties), parts);
    const required = (schema.required ?? []).filter((key) => !omitted.includes(key));
    return { ...schema, properties: withoutDefaults(properties), required: required.length > 0 ? required : undefined };
  }

  function pickedSchema(entry, parts) {
    const binding = BODY_FIELDS[entry];
    if (!binding) return undefined;
    const { from, required = [], optional = [] } = binding;
    const { properties } = validatorSchema(from);
    const fields = [...required, ...optional];
    const unknown = fields.find((key) => !properties[key]);
    if (unknown) throw new Error(`${from[1]} does not define "${unknown}"`);
    assertHandlerReads(entry, from[1], fields, parts);
    const picked = Object.fromEntries(fields.map((key) => [key, properties[key]]));
    return { type: "object", properties: withoutDefaults(picked), required: required.length > 0 ? required : undefined };
  }

  function requestSchema(entry, parts) {
    if (BODYLESS_WRITES.has(entry)) return undefined;
    if (DECLARED_BODIES[entry]) return toJsonSchema(DECLARED_BODIES[entry]);
    const [method, route] = entry.split(" ");
    return parsedSchema(parts, ROUTE_BODY_PARSE)
      ?? boundSchema(entry, parts)
      ?? pickedSchema(entry, parts)
      ?? registry.requests.get(operationKey(method, route))
      ?? (WRITE_METHODS.has(method) ? localSchema(parts) : undefined);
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
      for (const [, name, member] of text.matchAll(OPERATION_QUERY_SCHEMA)) Object.assign(parsed, querySchema(file, text, name, member).properties);
      for (const [, name] of text.matchAll(QUERY_READ)) names.add(name);
      for (const [, name, aliases = ""] of text.matchAll(QUERY_HELPER_READ)) [name, ...(aliases.match(/\w+/g) ?? [])].forEach((read) => names.add(read));
    }
    Object.keys(parsed).forEach((name) => names.add(name));
    if (names.size === 0) return [];
    const { id: _alias, ...taskId } = validatorSchema(TASK_ID).properties;
    const own = QUERY_VALIDATORS[entry] ? validatorSchema(QUERY_VALIDATORS[entry]).properties : {};
    const sources = [ENTRY_QUERY_FIELDS[entry] ?? {}, own, validatorSchema(LIST_QUERY).properties, taskId, PAGE_NUMBERS, parsed];
    return [...names].sort().map((name) => {
      const { default: _default, description, ...schema } = sources.find((properties) => properties[name])?.[name] ?? { type: "string" };
      const shape = schema.type === "object" ? { content: { "application/json": { schema } } } : { schema };
      return { name, in: "query", description: description ?? describeQueryParameter(name), ...shape };
    });
  }

  function documentedBody(entry, parts) {
    const schema = requestSchema(entry, parts);
    const extra = EXTRA_BODY_FIELDS[entry];
    if (!extra) return schema;
    assertHandlerReads(entry, "EXTRA_BODY_FIELDS", Object.keys(extra), parts);
    return { ...schema, properties: { ...schema.properties, ...extra } };
  }

  const registry = readRegistry();

  return {
    responseSchemas: registry.responses,
    readOperation(file, method, entry) {
      const parts = [...closure(file, method, true).values()].filter(({ text }) => text);
      return {
        requestSchema: documentedBody(entry, parts),
        queryParameters: QUERY_METHODS.has(method) ? queryParameters(entry, parts) : [],
        acceptsIdempotencyKey: !QUERY_METHODS.has(method) && parts.some(({ text }) => IDEMPOTENCY_READ.test(text)),
      };
    },
  };
}
