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
};
