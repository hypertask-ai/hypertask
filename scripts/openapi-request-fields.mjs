const DATABASE_INT_MAX = 2_147_483_647;
const LEASE_SECONDS_MAX = 1800;

const FIELD_DESCRIPTIONS = {
  active: "True turns it on, false turns it off",
  argument_hint: "Hint shown for the arguments the skill accepts",
  assignee: "User IDs to assign to the task",
  assignee_ids: "User IDs or agent UUIDs whose tasks the view shows",
  board_filters: "Advanced board filters, keyed by filter name",
  body: "Skill instructions in Markdown",
  body_html: "Report content as HTML",
  color: "Display color, such as #2563eb",
  content: "Page content in the format set by content_type",
  content_type: "Format of the submitted content",
  display_name: "Name shown to other people",
  entry_id: "ID of the time entry",
  filename: "File name with extension, without a path",
  filters: "Label and assignee filters for the view",
  inline_images: "Images embed inline by default; false keeps them as attachments",
  key: "Key of the feature flag",
  label_match: "Show tasks with all, any or none of the labels",
  label_names: "Label names to filter by",
  lease_token: "UUID you sent when you claimed the lease",
  markdown: "Full skill file in Markdown, including frontmatter",
  match: "Whether tasks must meet all filters or any",
  minutes: "Time spent in whole minutes, up to 24 hours",
  notification_ids: "IDs of the inbox notifications to change",
  order: "Direction of this sort level",
  page_id: "Numeric ID or public ID of the page",
  priority: "Priority: 0=None, 1=Urgent, 2=High, 3=Medium, 4=Low",
  project_id: "Numeric ID of the board",
  project_ids: "IDs of the boards the agent can access",
  raw_markdown: "Alias of markdown, used when markdown is absent",
  replyToMessageId: "ID of the message this one replies to",
  role: "Access level granted to the agent",
  sectionId: "ID of the board section to move the task to",
  set_as_default: "Set to true to make this your default view",
  sorting_mode: "Field used to sort tasks in the view",
  sorting_order: "Sort direction for sorting_mode",
  sorting_stack: "Up to two sort levels, applied in order",
  source_project_id: "Board ID used with source_unique_index",
  source_task_id: "Numeric ID of the source task",
  source_ticket_number: "Ticket number of the source task, such as DEMO-42",
  source_unique_index: "Number of the source task within its board",
  target_project_id: "Board ID used with target_unique_index",
  target_task_id: "Numeric ID of the target task",
  target_ticket_number: "Ticket number of the target task, such as DEMO-42",
  target_unique_index: "Number of the target task within its board",
  task_id: "Numeric ID of the task",
  task_ids: "Numeric IDs of the tasks",
  text: "Text of the message",
  ticket_number: "Ticket number such as DEMO-42",
  ttl_seconds: "Lease length in seconds, kept between 60 and 1800",
  unique_index: "Number of the task within its board, used with project_id",
  visibility: "Who can see the view",
  visible_section_ids: "IDs of the board sections the view shows",
};

const RELATION_FIELDS = { project_id: "Board ID used when a task's own board ID is absent" };
const SKILL_FIELDS = {
  name: "Display name of the skill",
  slug: "URL-safe identifier of the skill",
  description: "What the skill does and when to use it",
};
const AGENT_NAME = { display_name: "Name shown for the agent" };
const AGENT_REFERENCE = { agent_id: "ID of the agent to change" };
const SORT_LEVEL = { "sorting_stack.mode": "Field used for this sort level" };
const TITLED_VIEW = { ...SORT_LEVEL, title: "Name of the view" };
const MENTION = {
  "mentions.user_id": "Numeric ID of the mentioned user",
  "mentions.display_name": "Mentioned person's name as written in the text",
};
const REPORT_FIELDS = { slug: "URL slug of the report, unique within its board", title: "Title of the report", description: "Short summary of the report, or null for none" };

export const OPERATION_FIELD_DESCRIPTIONS = {
  "POST /api/mcp/admin/agents": AGENT_NAME,
  "POST /api/mcp/admin/keys": {
    name: "Name that identifies the key",
    scope: "What the key can access. Defaults to management.",
    expiresInDays: "Days until the key expires",
    teamId: "ID of the team the key belongs to",
  },
  "DELETE /api/mcp/admin/keys": { keyId: "Numeric ID of the key to revoke, as a string" },
  "POST /api/mcp/admin/team-gateway-keys": {
    targets: "Teams to provision, each with its gateway key",
    "targets.teamId": "ID of the team; required without teamIdPrefix",
    "targets.teamIdPrefix": "Start of the team ID; requires ownerEmail",
    "targets.ownerEmail": "Email of the team owner, used to confirm the team",
    "targets.apiKey": "Gateway API key, starting with vck_",
    removeMatchingLegacyRows: "Remove older stored copies of the same key. Defaults to true.",
  },
  "POST /api/mcp/admin/tokens": { expires_in_days: "Days until the token expires. Defaults to 30." },
  "DELETE /api/mcp/admin/tokens": { token: "Token to revoke", revoke_all: "Send true to revoke every token" },
  "POST /api/mcp/agents/board-access-requests": { project_id: "ID of the board the agent needs", reason: "Why the agent needs access to the board" },
  "POST /api/mcp/agents/create": AGENT_NAME,
  "POST /api/mcp/agents/revoke": AGENT_REFERENCE,
  "POST /api/mcp/agents/rotate-token": AGENT_REFERENCE,
  "POST /api/mcp/agents/runs/[id]/activities": {
    type: "Kind of activity, such as thought, action or response",
    text: "What the agent did, thought or asked",
    link: "HTTP(S) URL to open; only valid for action activities",
    options: "Choices offered to the person; required for elicitation activities",
    replyToMessageId: "Message being answered; only valid for response activities",
  },
  "POST /api/mcp/agents/runs/[id]/activities/[activityId]/select": { value: "Value of the option the person selected" },
  "POST /api/mcp/agents/runtime-heartbeat": {
    sequence: "Positive number that increases with every heartbeat",
    worker_id: "Identifier of the worker process",
    runtime: "Name of the runtime the agent uses",
    model: "Name of the AI model the agent uses",
    scope_label: "Short label for the work the agent covers",
    cadence_seconds: "Seconds between heartbeats, kept between 10 and 3600",
    last_progress_at: "ISO 8601 time of the last real progress",
    queue: "Up to 50 tickets the agent is running or waiting on",
    processed_tickets: "Up to 50 tickets the agent recently finished",
    source_sections: "Up to 20 board sections the agent takes work from",
  },
  "POST /api/mcp/agents/[agentId]": {
    taskId: "Numeric ID of the task the run works on",
    source: "Origin of the run; always runtime",
    title: "Title of the run",
    projectId: "Numeric ID of the task's board",
    boardNumber: "Number of the task within its board",
  },
  "PATCH /api/mcp/agents/[agentId]": {
    ...AGENT_NAME,
    picture: "New profile picture for the agent",
    "picture.content_type": "Image format of the picture",
    archived: "True archives the agent, false restores it",
    add_project_ids: "IDs of boards to give the agent access to",
    remove_project_ids: "IDs of boards to remove from the agent",
  },
  "POST /api/mcp/ai/improve": {
    project_id: "ID of the board that gives the text context",
    task_id: "ID of the task that gives the text context",
    text: "Text to improve",
    command: "Edit to apply to the text. Defaults to ImproveReadability.",
  },
  "POST /api/mcp/ai/sessions": { id: "UUID you choose for the new session", title: "Title of the session", project_id: "ID of the board to link to the session" },
  "PATCH /api/mcp/ai/sessions/[sessionId]": { title: "New title of the session" },
  "POST /api/mcp/ai/task-writer": {
    prompt: "What the AI should write",
    mode: "Writing mode. Defaults to task_writer.",
    task_ids: "IDs of tasks to use as context",
    task_title: "Current task title to work from",
    task_description: "Current task description to work from",
    custom_instructions: "Extra writing instructions for this request",
  },
  "POST /api/mcp/chat/activity": { text: "Progress text to show in the chat, up to 2,000 characters", clientMessageId: "Unique ID you choose for this activity, 8 to 64 characters" },
  "POST /api/mcp/chat/rooms/[roomId]/messages": { ticketNumber: "Ticket number the message is about, such as DEMO-42" },
  "POST /api/mcp/chat/sessions/[sessionId]/messages": { proposal: "Ticket proposal to show with the message" },
  "POST /api/mcp/cli-error": {
    command: "CLI command that failed",
    error: "Error name or code, without user data",
    status: "HTTP status code the CLI received",
    version: "Version of the CLI",
    os: "Operating system the CLI ran on",
  },
  "POST /api/mcp/comments": { ...MENTION, "attachments.content_type": "MIME type of the file" },
  "PATCH /api/mcp/comments/[comment_id]": { ...MENTION, text: "New comment text" },
  "POST /api/mcp/custom-fields": {
    name: "Name of the custom field",
    type: "Kind of value the field holds",
    options: "Choices for a Select field",
    "options.id": "Unique ID of the choice",
    "options.label": "Text shown for the choice",
    "options.color": "Color of the choice",
  },
  "POST /api/mcp/decisions": { question: "Question the person needs to answer" },
  "PATCH /api/mcp/decisions/[id]": {
    action: "Whether to answer or cancel the decision",
    selected_option: "Chosen option; required when action is answer",
    note: "Note saved with the answer",
  },
  "POST /api/mcp/drafts": { draft_type: "Whether the draft is a comment or a task description", text: "Text of the draft comment or description" },
  "PATCH /api/mcp/drafts/[draft_id]": { text: "New draft content" },
  "POST /api/mcp/feedback": {
    surface: "Where the problem happened",
    client: "Short name of the client that sent the feedback",
    tool: "Tool, command or endpoint the feedback is about",
    errorCode: "Error code the caller received",
  },
  "PATCH /api/mcp/flags": {
    mode: "Audience the flag is switched to",
    reason: "Why the flag changes",
    failure: "Reason or URL for a failed live check",
    qaPass: "Evidence that live QA passed",
    ownerRequest: "Record of the owner's direct request",
    "ownerRequest.source": "Where the owner made the request",
    "ownerRequest.quote": "Owner's exact words",
    "ownerRequest.requestedAt": "ISO 8601 time of the request, with offset",
  },
  "POST /api/mcp/flags/reviews": {
    mode: "Audience under review; always EVERYONE",
    aiReviewUrl: "URL of the AI review",
    independentReview: "Outcome of the independent review",
    liveQaUrl: "URL of the live QA evidence",
    inboxCycle: "Result of the inbox cycle check; always passed",
  },
  "POST /api/mcp/manager-leases": {
    action: "Lease operation to run",
    operationId: "Unique ID that makes a retry safe",
    session: "Name of the session that holds the lease",
    grant: "Secret grant that proves lease ownership",
    grantHash: "SHA-256 hash of the grant, as 64 hex characters",
    ttlMinutes: "Lease length in minutes, 1 to 240; required for take",
  },
  "POST /api/mcp/pages/archive": { id: "Alias of page_id" },
  "POST /api/mcp/pages/create": { title: "Title of the page", parent_page_id: "ID of the page to nest this page under" },
  "POST /api/mcp/pages/restore": { id: "Alias of page_id", version_id: "ID of the page version to restore" },
  "POST /api/mcp/pages/update": {
    title: "New title of the page",
    mode: "Whether content replaces, follows or precedes the current content",
    if_version: "Update only if the page is still at this version",
    note: "Short note about the change, kept in version history",
  },
  "POST /api/mcp/projects/archive": { status: "Archive hides the board, Normal restores it" },
  "PATCH /api/mcp/projects/[projectId]": { title: "New name of the board" },
  "PUT /api/mcp/projects/[projectId]/github": { repositoryIds: "GitHub repository IDs to link; replaces the current list" },
  "PUT /api/mcp/projects/[projectId]/instructions": { custom_instruction: "Instructions the AI follows on this board", model_selected: "ID of the AI model the board uses" },
  "POST /api/mcp/projects/[projectId]/labels": { name: "Name of the label" },
  "POST /api/mcp/projects/[projectId]/members": { userToAdd: "Email, numeric user ID or agent UUID to add to the board" },
  "PUT /api/mcp/projects/[projectId]/playbook": {
    definition_of_done: "Conditions a task must meet before it is done",
    working_rules: "Rules everyone follows on this board",
    notes: "Extra context for people and agents",
  },
  "POST /api/mcp/projects/[projectId]/sections": { title: "Name of the section", after_section_id: "ID of the section to place this one after" },
  "POST /api/mcp/reports/create": REPORT_FIELDS,
  "POST /api/mcp/reports/delete": { slug: "URL slug of the report to delete" },
  "POST /api/mcp/reports/status-update": { range: "Time range the report covers, such as 7d" },
  "POST /api/mcp/reports/update": { ...REPORT_FIELDS, slug: "URL slug of the report to update" },
  "POST /api/mcp/skills": SKILL_FIELDS,
  "POST /api/mcp/skills/import": { url: "GitHub URL to import skills from", scope: "Whether skills are personal or shared on a board", slugs: "Slugs of the skills to import" },
  "PATCH /api/mcp/skills/[skill_id]": SKILL_FIELDS,
  "POST /api/mcp/tasks/attachments": {
    comment_id: "ID of the comment to attach the files to",
    files: "Files to attach, up to 10 per request",
    "files.content_type": "MIME type of the file",
  },
  "POST /api/mcp/tasks/batch": {
    op: "Whether to get or update the tasks",
    ticket_numbers: "Ticket numbers of the tasks, such as DEMO-42",
    identifiers: "Tasks to get, each named by any supported identifier",
    updates: "Changes to make, one entry per task",
    "updates.title": "New title of the task",
    "updates.description": "New description of the task",
    "updates.labels": "Label IDs or names that replace the current labels",
    "updates.due_date": "Due date in ISO 8601 format, or null to clear",
    "updates.assignee": "User IDs to assign; an empty array removes all people",
  },
  "POST /api/mcp/tasks/card-actions": { action: "Whether to change the star or the inbox state" },
  "POST /api/mcp/tasks/description-restore": { version_id: "ID of the description version to restore" },
  "POST /api/mcp/tasks/escalate": { reason: "Why the task needs a person, up to 2,000 characters", attempts_summary: "What was already tried, up to 5,000 characters" },
  "POST /api/mcp/tasks/evidence": {
    type: "Kind of evidence, such as TestRun or Screenshot",
    title: "Short title of the evidence",
    url: "Link to the evidence",
    summary: "What the evidence shows",
  },
  "POST /api/mcp/tasks/lease/claim": {
    lease_token: "UUID you choose for this lease; send it again to extend it",
    require_assignment: "Claim only if you are the only assigned agent",
    require_unassigned: "Claim only if the task has no assignees",
    require_no_agent_assignment: "Claim only if no agent is assigned",
  },
  "POST /api/mcp/tasks/related": { text: "Text to compare with existing tasks", limit: "Maximum number of related tasks to return" },
  "POST /api/mcp/tasks/relations": RELATION_FIELDS,
  "DELETE /api/mcp/tasks/relations": RELATION_FIELDS,
  "POST /api/mcp/tasks/session": {
    session_id: "ID of the agent session, up to 200 characters",
    status: "Session status: Active, Idle or Dead",
    resume_command: "Command that resumes the session, up to 1,000 characters",
  },
  "POST /api/mcp/tasks/update": {
    title: "New title of the task",
    estimate: "Size: 0=none, 2=XS, 3=S, 4=M, 5=L, 6=XL (1 is invalid)",
    status: "Normal restores the task; Archive or Deleted removes it from the board",
    assignee: "User IDs to assign; an empty array removes all people",
  },
  "POST /api/mcp/teams/[teamId]/boards": {
    "sections.title": "Name of the section",
    "labels.name": "Name of the label",
    "tasks.title": "Title of the starter task",
    "tasks.description": "Description of the starter task",
    "tasks.label_names": "Names of labels to apply to the task",
  },
  "POST /api/mcp/time/update": {
    date: "Day the time was spent, in YYYY-MM-DD format",
    note: "New note for the time entry",
    timezone_offset_minutes: "Minutes west of UTC, as JavaScript getTimezoneOffset returns",
  },
  "PATCH /api/mcp/user/profile": { displayName: "Name shown to other people", photoURL: "URL of the profile picture" },
  "POST /api/mcp/view": TITLED_VIEW,
  "PATCH /api/mcp/view/[viewId]": TITLED_VIEW,
  "POST /api/mcp/webhooks": {
    action: "Webhook operation to run. Defaults to configure.",
    rotate_secret: "Send true to replace the signing secret",
    url: "HTTPS URL that receives the events",
    events: "Event names to send to the webhook",
    active: "Whether the webhook sends events",
    delivery_id: "ID of the past delivery to replay",
    auth_header_name: "Name of a custom header sent with each delivery",
    auth_header_value: "Value of the custom header",
    bearer_secret: "Token sent as a Bearer Authorization header",
    clear_auth_header: "Send true to remove the stored header",
  },
};

const FIELD_MAXIMUMS = {
  comment_id: DATABASE_INT_MAX,
  labels: DATABASE_INT_MAX,
  parent_task_id: DATABASE_INT_MAX,
  project_id: DATABASE_INT_MAX,
  task_id: DATABASE_INT_MAX,
  ttl_seconds: LEASE_SECONDS_MAX,
  unique_index: DATABASE_INT_MAX,
};

const acceptsNumber = ({ type }) => [type].flat().some((name) => name === "number" || name === "integer");

export function documentRequestSchema(entry, schema) {
  const specific = OPERATION_FIELD_DESCRIPTIONS[entry] ?? {};
  const unused = new Set(Object.keys(specific));

  function describe(name, path, property) {
    unused.delete(path);
    const description = specific[path] ?? property.description ?? FIELD_DESCRIPTIONS[name];
    if (!description?.trim()) throw new Error(`${entry} body field "${path}" needs a description in scripts/openapi-request-fields.mjs`);
    return { ...visit(property, name, path), description };
  }

  function visit(node, name, path) {
    const { properties, items, additionalProperties } = node;
    const prefix = path ? `${path}.` : "";
    const variants = ["anyOf", "oneOf", "allOf"].filter((keyword) => node[keyword]);
    return {
      ...node,
      ...(properties ? { properties: Object.fromEntries(Object.entries(properties).map(([key, property]) => [key, describe(key, `${prefix}${key}`, property)])) } : {}),
      ...(items ? { items: visit(items, name, path) } : {}),
      ...(additionalProperties && typeof additionalProperties === "object" ? { additionalProperties: visit(additionalProperties, name, path) } : {}),
      ...Object.fromEntries(variants.map((keyword) => [keyword, node[keyword].map((variant) => visit(variant, name, path))])),
      ...(acceptsNumber(node) && !("maximum" in node) && FIELD_MAXIMUMS[name] ? { maximum: FIELD_MAXIMUMS[name] } : {}),
    };
  }

  const documented = visit(schema, "", "");
  if (unused.size > 0) throw new Error(`${entry} has no body field ${[...unused].map((path) => `"${path}"`).join(", ")}`);
  return documented;
}
