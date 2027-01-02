const UUID = "3f2b8c1e-5a4d-4e6f-9b7a-2c1d0e9f8a7b";

const QUERY_DESCRIPTIONS = {
  agent_id: "ID of the agent to match",
  agent_invocations: "Set to true to return agent invocations instead of notifications",
  assigned_to: "Match tasks assigned to this user or agent",
  attachment_id: "ID of the attachment to download",
  board: "ID of the board to report on",
  boardId: "ID of the board to match",
  board_id: "ID of the board to match",
  created_by: "Match items created by this user",
  created_since: "Match items created since this date",
  cursor: "Cursor from the previous page's nextCursor",
  date: "Calendar date in YYYY-MM-DD format",
  due_date_after: "Match tasks due after this date",
  due_date_before: "Match tasks due before this date",
  exclude_blocked: "Set to true to leave out blocked tasks",
  fields: "Comma-separated list of fields to return",
  filter: "Structured filter as a JSON object",
  format: "Format of the returned content",
  from: "Start of the date range, inclusive",
  group_by: "Dimension used to group the results",
  id: "ID of the item to act on",
  include: "Extra data to include, such as hygiene",
  include_hidden: "Set to true to include hidden items",
  key: "Key of the single item to return",
  labels: "Comma-separated labels to match",
  limit: "Maximum number of items to return",
  offset: "Number of items to skip before the first result",
  overdue_only: "Set to true to return only overdue tasks",
  page_id: "ID of the page",
  priority: "Match tasks with this priority",
  project: "ID of the board to match",
  projectId: "ID of the board",
  project_id: "ID of the board",
  q: "Text to search for",
  query: "Text to search for",
  range: "Time range covered by the report",
  running: "Set to true to return only running timers",
  search: "Text to search for",
  section: "Match tasks in this board section",
  section_id: "ID of the board section to match",
  session_id: "ID of the session to return",
  since: "Return only activity from this time on",
  slug: "URL slug of the report",
  sort: "Field used to order the results",
  sort_by: "Field used to order the results",
  sort_order: "Sort direction",
  state: "Match items in this state",
  status: "Match items with this status",
  summary: "Set to true to return a shorter summary",
  task: "Task ID or ticket number to report on",
  task_id: "ID of the task",
  team: "ID of the team to report on",
  team_id: "ID of the team",
  ticket_number: "Ticket number such as DEMO-42",
  to: "End of the date range, inclusive",
  unanswered: "Set to true to return only unanswered items",
  unique_index: "Number of the task within its board, used with project_id",
  updated_since: "Match items updated since this date",
  user: "User ID to report on, or me",
  user_id: "ID of the user to match",
  visibility: "Match items with this visibility",
  waiting_on: "Return open questions waiting on this user or agent ID, or me",
};

const NAME_PATTERNS = [
  [/^include_(.+)$/, (rest) => `Set to true to include ${rest} in the response`],
  [/^has_(.+)$/, (rest) => `Filter on ${rest}: true for tasks with, false for tasks without`],
  [/^(.+)$/, (rest) => `Value of ${rest} to match`],
];

export function describeQueryParameter(name) {
  if (QUERY_DESCRIPTIONS[name]) return QUERY_DESCRIPTIONS[name];
  const [pattern, describe] = NAME_PATTERNS.find(([candidate]) => candidate.test(name));
  return describe(pattern.exec(name)[1].replaceAll("_", " "));
}

const PATH_PARAMETERS = {
  activityId: ["ID of the agent run activity"],
  agentId: ["ID of the agent"],
  comment_id: ["Numeric ID of the comment", "501"],
  "decisions/id": ["ID of the decision request"],
  draft_id: ["Numeric ID of the draft", "701"],
  fieldId: ["ID of the custom field"],
  messageId: ["ID of the chat room message"],
  operation: ["Name of the factory operation", "status"],
  projectId: ["Numeric ID of the board", "101"],
  requestId: ["ID of the board access request"],
  roomId: ["ID of the chat room"],
  "runs/id": ["ID of the agent run"],
  sectionId: ["Numeric ID of the board section", "301"],
  sessionId: ["ID of the chat session"],
  skill_id: ["Numeric ID of the skill", "801"],
  taskId: ["Numeric ID of the task", "4201"],
  teamId: ["ID of the team"],
  viewId: ["ID of the saved view"],
  "webhooks/id": ["ID of the webhook subscription"],
};

export function documentPathParameter(name, parent) {
  const documented = PATH_PARAMETERS[`${parent}/${name}`] ?? PATH_PARAMETERS[name];
  if (!documented) throw new Error(`Path parameter "${name}" after "${parent}" needs an entry in PATH_PARAMETERS`);
  const [description, example = UUID] = documented;
  return { description, example };
}

const SUMMARIES = {
  "POST admin/agents/[agentId]/token": "Rotate admin agent token",
  "GET agents/analytics": "Get agent analytics",
  "POST agents/rotate-token": "Rotate agent token",
  "POST agents/runs/[id]/activities/[activityId]/select": "Select agent run activity option",
  "POST agents/runtime-heartbeat": "Send agent runtime heartbeat",
  "POST agents/[agentId]": "Open agent run",
  "POST ai/improve": "Improve text with AI",
  "GET ai/models/status": "Get AI model status",
  "POST ai/task-writer": "Write task content with AI",
  "POST assignees/assign": "Assign or unassign task",
  "POST chat/activity": "Report chat activity",
  "POST chat/heartbeat": "Send chat heartbeat",
  "GET chat/pending": "List pending chat messages",
  "POST chat/rooms/messages/[messageId]/handled": "Mark chat room message as handled",
  "GET chat/rooms/pending": "List pending chat room messages",
  "POST cli-error": "Report CLI error",
  "POST comments/[comment_id]/reactions": "Add or remove comment reaction",
  "POST custom-fields/value": "Set custom field value",
  "PATCH decisions/[id]": "Answer or cancel decision",
  "GET factory/[operation]": "Get factory operation",
  "POST factory/[operation]": "Run factory operation",
  "POST feedback": "Send feedback",
  "GET hello": "Get agent welcome guide",
  "POST hello": "Get agent welcome guide with POST",
  "GET inbox/composition": "Get inbox composition",
  "POST inbox/move": "Move task to inbox",
  "POST inbox/seen": "Mark inbox items as seen",
  "POST manager-leases": "Change manager lease",
  "GET projects/[projectId]/github": "Get board GitHub repositories",
  "PUT projects/[projectId]/github": "Replace board GitHub repositories",
  "GET projects/[projectId]/instructions": "Get board instructions",
  "PUT projects/[projectId]/instructions": "Replace board instructions",
  "POST projects/[projectId]/members": "Add board member",
  "POST reports/status-update": "Create status update report",
  "POST tasks/batch": "Get or update tasks in a batch",
  "POST tasks/card-actions": "Star task or move it to inbox",
  "POST tasks/description-restore": "Restore task description version",
  "POST tasks/evidence": "Add task evidence",
  "POST tasks/lease/claim": "Claim task lease",
  "POST tasks/lease/heartbeat": "Renew task lease",
  "POST tasks/lease/release": "Release task lease",
  "GET tasks/evidence": "List task evidence",
  "GET tasks/mine": "List my tasks",
  "GET tasks/next": "List next tasks to work on",
  "GET tasks/related": "Find related tasks",
  "POST tasks/related": "Find tasks related to text or a task",
  "GET tasks/session": "List task sessions",
  "POST tasks/session": "Record task session",
  "GET tasks/share": "Get task share settings",
  "POST tasks/share": "Change task share settings",
  "POST tasks/waiting-on": "Set who a task is waiting on",
  "GET tasks/[taskId]/agent-activity": "List task agent activity",
  "GET time/report": "Get time report",
  "GET time/running": "List running timers",
  "POST time/status": "Get timer status",
  "DELETE token": "Revoke token",
  "GET token": "Get token status",
  "GET view": "List views",
};

const METHOD_VERBS = { POST: "Create", PUT: "Replace", PATCH: "Update", DELETE: "Delete" };
const ACTIONS = /^(?:apply|archive|create|delete|escalate|follow|get|import|log|move|pause|publish|refresh|restore|resume|revoke|start|stop|test|unarchive|update)$/;
const LISTINGS = /^(?:list|search)$/;
const RENAMED = { ai: "AI", inbox: "inbox items", projects: "boards", time: "time entries" };

const words = (segment) => (RENAMED[segment] ?? segment).replaceAll("-", " ");
const singular = (text) => text.replace(/ies$/, "y").replace(/s$/, "");
const capitalize = (text) => text[0].toUpperCase() + text.slice(1);

export function summarizeOperation(method, route) {
  const path = route.replace("/api/mcp/", "");
  const known = SUMMARIES[`${method} ${path}`];
  if (known) return known;
  const segments = path.split("/");
  const names = segments.filter((segment) => !segment.startsWith("["));
  const last = names.at(-1);
  const verb = ACTIONS.test(last) || LISTINGS.test(last) ? capitalize(names.pop()) : METHOD_VERBS[method];
  const resource = [...names.slice(0, -1).map((name) => singular(words(name))), words(names.at(-1))].join(" ");
  if (LISTINGS.test(last)) return `${verb} ${resource}`;
  if (verb) return `${verb} ${singular(resource)}`;
  const single = segments.at(-1).startsWith("[") || !resource.endsWith("s");
  return single ? `Get ${singular(resource)}` : `List ${resource}`;
}

const createdAt = "2026-01-15T09:30:00.000Z";

export const SCHEMA_EXAMPLES = {
  CommentSummary: { id: 501, text: "<p>Ready for review.</p>", type: "Comment", creatorId: 7, createdAt },
  ProblemDetails: {
    type: "about:blank", title: "Bad Request", status: 400, detail: 'Unknown query parameter "zzbogus".', instance: "/api/mcp/projects",
    success: false, error: 'Unknown query parameter "zzbogus".', code: "unknown_query_parameter", field: "zzbogus",
  },
  ProjectSummary: { id: 101, title: "Demo board", name: "Demo board", uniqueIdentifier: "DEMO", ownerId: 7, memberCount: 3, taskCount: 42, status: "Normal", createdAt },
  TaskSummary: { id: 4201, ticketNumber: "DEMO-42", uniqueIndex: 42, title: "Publish release notes", section: "In progress", projectId: 101, status: "Normal", priority: "High", createdAt },
};

export const REQUEST_EXAMPLES = {
  "POST /api/mcp/comments": { task_id: 4201, text: "<p>Ready for review.</p>" },
  "POST /api/mcp/tasks/create": { project_id: 101, title: "Publish release notes", description: "<p>Cover every change since the last release.</p>" },
  "POST /api/mcp/tasks/update": { task_id: 4201, title: "Publish January release notes", priority: 2 },
  "DELETE /api/mcp/tasks/relations": { relation_type: "BlockedBy", source_task_id: 4201, target_task_id: 4202 },
  "PATCH /api/mcp/decisions/[id]": { action: "answer", selected_option: "Ship now" },
  "POST /api/mcp/admin/team-gateway-keys": { targets: [{ teamId: UUID, apiKey: "vck_example" }] },
  "POST /api/mcp/agents/runs/[id]/activities": { type: "action", text: "Opened a pull request" },
  "POST /api/mcp/agents/runtime-heartbeat": { sequence: 1, worker_id: "worker-1", cadence_seconds: 30 },
  "POST /api/mcp/assignees/assign": { task_id: 4201, user_id: 7, intent: "assign" },
  "POST /api/mcp/custom-fields/value": { task_id: 4201, field_name: "Budget", value: 1200 },
  "POST /api/mcp/feedback": { surface: "api", kind: "friction", note: "The error did not name the missing field." },
  "POST /api/mcp/manager-leases": { action: "take", grantHash: "0".repeat(64), session: "session-42", ttlMinutes: 30 },
  "POST /api/mcp/skills": { scope: "project", project_id: 101, name: "Release notes", body: "List every change since the last release." },
  "POST /api/mcp/tasks/attachments": { task_id: 4201, files: [{ filename: "notes.txt", content_type: "text/plain", data: "UmVhZHkgZm9yIHJldmlldy4=" }] },
  "POST /api/mcp/tasks/batch": { op: "get", task_ids: [4201, 4202] },
  "POST /api/mcp/tasks/escalate": { task_id: 4201, reason: "Needs a product decision" },
  "POST /api/mcp/tasks/evidence": { task_id: 4201, type: "TestRun", title: "Release checks passed" },
  "POST /api/mcp/tasks/related": { task_id: 4201, limit: 10 },
  "POST /api/mcp/tasks/relations": { relation_type: "BlockedBy", source_task_id: 4201, target_task_id: 4202 },
  "POST /api/mcp/tasks/session": { task_id: 4201, session_id: "session-42", status: "Active" },
  "POST /api/mcp/tasks/waiting-on": { taskId: 4201, userId: 7, reason: "Needs a product decision" },
  "POST /api/mcp/time/update": { entry_id: 901, minutes: 45 },
  "POST /api/mcp/webhooks": { agent_id: "self", action: "configure", url: "https://example.com/hooks", events: ["task.assigned"] },
};

const NAMED_VALUES = {
  after_section_id: [301], agent_id: [UUID], answer: ["Ship now"], apiKey: ["vck_example"], body_html: ["<p>All work is on track.</p>"], boardNumber: [42],
  board_id: [101], board: [101], boardId: [101], color: ["#2563eb"], comment_id: [501], content_type: ["text/html"], count: [1],
  creatorId: [7], cursor: ["eyJpZCI6NDIwMX0"], date: ["2026-01-15"], displayName: ["Demo User"], display_name: ["Demo Agent"], draft_id: [701],
  due_date: ["2026-01-31"], email: ["demo@example.com"], emoji: ["👍"], entry_id: [901], error: ["TypeError"], errorCode: ["not_found"], fields: ["id,title"],
  from: ["2026-01-01"], group_by: ["model"], id: [101, UUID], include: ["hygiene"], key: ["example-key"], keyId: [12], labels: ["bug"], limit: [20], minutes: [30],
  name: ["Release notes"], notification_ids: [[601]], offset: [0], options: [["Ship now", "Wait"]], ownerEmail: ["demo@example.com"], parent_page_id: [201], page_id: [201],
  projectId: [101], project: [101], project_id: [101], project_ids: [[101]], prompt: ["Write a task for the January release notes"], provider: ["anthropic"], q: ["release notes"],
  query: ["release notes"], question: ["Ship the release today?"], repositoryIds: [["123456"]], search: ["release notes"], section: ["In progress"], section_id: [301],
  sectionId: [301], since: [createdAt], slug: ["weekly-status"], sort: ["createdAt:desc"], state: ["waiting"], source_task_id: [4201], target_project_id: [102], target_section_id: [302],
  task: ["DEMO-42", 4201], taskId: [4201], task_id: [4201], teamIdPrefix: ["3f2b8c1e"], text: ["Ready for review."], ticketNumber: ["DEMO-42"], ticket_number: ["DEMO-42"],
  title: ["Publish release notes"], to: ["2026-01-31"], tool: ["tasks.list"], total: [1], type: ["Comment"], uniqueIndex: [42], unique_index: [42],
  action: ["star"], agentName: ["Demo Agent"], agent_display_name: ["Demo Agent"], assignStatus: ["Assigned"], boardTitle: ["Demo board"],
  command: ["ImproveReadability"], content: ["Ready for review."], created_by: [7], customInstruction: ["Write short release notes."],
  custom_instruction: ["Write short release notes."], definition_of_done: [["Release notes are published"]], description: ["Covers every change since the last release."],
  draftType: ["comment"], fileName: ["notes.txt"], fileType: ["text/plain"], filter: [{ section: "In progress" }], from_user_id: [7], headline: ["1 task finished this week"],
  holder: ["Demo Agent"], html: ["<p>Ready for review.</p>"], kind: ["question"], leaseToken: ["example-lease-token"], link: ["https://example.com/demo"],
  markdown: ["---\nname: Release notes\n---\nList every change since the last release."], message: ["Done"], mode: ["task_writer"], model: ["claude-haiku-5.5"],
  note: ["Checked with the team."], answerNote: ["Checked with the team."], previousMode: ["OWNER_ONLY"], range: ["7d"], reason: ["Needed for the January release"],
  resumeCommand: ["claude --resume session-42"], role: ["assistant"], scope: ["user"], section_title: ["In progress"], shareType: ["public"], snippet: ["Covers every change"],
  status: ["Normal"], summary: ["All release checks passed"], team: [UUID], token: ["example-token"], trigger: ["chat"], userName: ["Demo User"],
  value: ["Ship now"], visibility: ["Public"], warning: ["Store this token now. It is shown once."],
  user: ["me"], userId: [7], userToAdd: [7], user_id: [7], version: ["1.4.0", 3], version_id: [12], waiting_on: ["me"],
};
const TASK_IDENTIFIERS = new Set(["task_id", "ticket_number", "unique_index", "project_id", "id", "page_id"]);
const INACTIVE = /^(?:revoked|archived|duplicate|edited|stopped|partial|cooldown|answered)|truncated$/i;
const NEXT_PAGE = /^nextCursor$/;
const MOMENT = /(?:_at|At|_since|_after|_before|lastRequest)$/;
const FLAG_NAME = /^(?:include_|has_|exclude_|overdue_only$|running$|unanswered$)/;
const JSON_TYPES = {
  array: Array.isArray, boolean: (value) => typeof value === "boolean", integer: Number.isInteger, null: (value) => value === null,
  number: Number.isFinite, object: (value) => typeof value === "object" && value !== null && !Array.isArray(value), string: (value) => typeof value === "string",
};

function accepts(schema, value) {
  if (schema.anyOf) return schema.anyOf.some((variant) => accepts(variant, value));
  if (schema.$ref) return false;
  if (schema.type && ![schema.type].flat().some((type) => JSON_TYPES[type](value))) return false;
  if (schema.enum && !schema.enum.includes(value)) return false;
  if ("const" in schema && schema.const !== value) return false;
  if (Array.isArray(value)) return value.every((item) => accepts(schema.items ?? {}, item));
  if (JSON_TYPES.object(value) && schema.additionalProperties === false) return Object.keys(value).every((key) => Object.hasOwn(schema.properties ?? {}, key));
  if (typeof value === "number") return value > (schema.exclusiveMinimum ?? -Infinity) && value >= (schema.minimum ?? -Infinity) && value <= (schema.maximum ?? Infinity);
  if (typeof value !== "string") return true;
  return value.length >= (schema.minLength ?? 0) && value.length <= (schema.maxLength ?? Infinity) && (!schema.pattern || new RegExp(schema.pattern).test(value));
}

function scalarExample(schema, name) {
  const label = words(name.replaceAll("_", "-").replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase());
  const candidates = [
    ...(INACTIVE.test(name) ? [null, false] : []), ...(NEXT_PAGE.test(name) ? [null] : []), ...(NAMED_VALUES[name] ?? []).map(String),
    ...(FLAG_NAME.test(name) ? ["true"] : []), ...(MOMENT.test(name) || schema.format === "date-time" ? [createdAt] : []),
    ...(/url$/i.test(name) || schema.format === "uri" ? ["https://example.com/demo"] : []), ...(/id$/i.test(name) || schema.format === "uuid" ? [101, UUID] : []),
    `Example ${label}`, `example-${label.replaceAll(" ", "-")}`, "example", "1.4.0", 1, 30, true, "42", null,
  ];
  const value = candidates.find((candidate) => accepts(schema, candidate));
  if (value === undefined) throw new Error(`No example value fits "${name}": ${JSON.stringify(schema)}`);
  return value;
}

function exampleKeys({ properties, required = [] }, isRequest) {
  const names = Object.keys(properties);
  const others = names.filter((name) => !TASK_IDENTIFIERS.has(name));
  if (isRequest) {
    const identifier = ["task_id", "page_id"].filter((name) => names.includes(name)).slice(0, 1);
    return new Set([...identifier, ...(required.length > 0 ? required : others.slice(0, 1))]);
  }
  if (required.some((name) => name !== "success")) return new Set(required);
  if (names.includes("success")) return new Set(["success", ...names.filter((name) => name !== "success").slice(0, 1)]);
  const scalars = names.filter((name) => !properties[name].$ref && ![properties[name].type].flat().some((type) => type === "array" || type === "object"));
  return new Set((scalars.length > 0 ? scalars : names).slice(0, 5));
}

function synthesize(schema, name, schemas, isRequest) {
  const component = schema.$ref?.split("/").at(-1);
  if (component) return SCHEMA_EXAMPLES[component] ?? synthesize(schemas[component], name, schemas, isRequest);
  if ("const" in schema) return schema.const;
  if (schema.enum) return schema.enum[0];
  const named = NAMED_VALUES[name]?.find((value) => accepts(schema, value));
  if (named !== undefined) return named;
  if (schema.anyOf) return synthesize(schema.anyOf[0], name, schemas, isRequest);
  if (schema.properties) return Object.fromEntries(Array.from(exampleKeys(schema, isRequest), (key) => [key, synthesize(schema.properties[key], key, schemas, isRequest)]));
  const types = [schema.type].flat();
  if (types.includes("object")) return {};
  if (!types.includes("array")) return scalarExample(schema, name);
  return schema.items?.type === "object" && !schema.items.properties ? [] : [synthesize(schema.items ?? {}, singular(name), schemas, isRequest)];
}

export function withExamples(spec) {
  const { schemas } = spec.components;
  const mediaExample = (content, name, isRequest) => {
    const media = content?.["application/json"];
    return media ? { ...content, "application/json": { ...media, example: media.example ?? synthesize(media.schema, name, schemas, isRequest) } } : content;
  };
  const parameterExample = (parameter) => {
    if (parameter.$ref || "example" in parameter) return parameter;
    if (parameter.content) return { ...parameter, content: mediaExample(parameter.content, parameter.name, false) };
    return { ...parameter, example: synthesize(parameter.schema, parameter.name, schemas, false) };
  };
  const operationExamples = (operation) => ({
    ...operation,
    ...(operation.parameters ? { parameters: operation.parameters.map(parameterExample) } : {}),
    ...(operation.requestBody ? { requestBody: { ...operation.requestBody, content: mediaExample(operation.requestBody.content, "body", true) } } : {}),
    responses: Object.fromEntries(Object.entries(operation.responses).map(([status, response]) => [status, status < "300" && response.content ? { ...response, content: mediaExample(response.content, "reply", false) } : response])),
  });
  const paths = Object.fromEntries(Object.entries(spec.paths).map(([route, item]) => [
    route, Object.fromEntries(Object.entries(item).map(([key, value]) => [key, key === "parameters" ? value.map(parameterExample) : operationExamples(value)])),
  ]));
  return { ...spec, paths };
}
