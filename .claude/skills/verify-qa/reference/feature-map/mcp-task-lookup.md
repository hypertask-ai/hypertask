# MCP task lookup and hello

## Sub-features

- `unknown-input-field-guidance` Unknown input field guidance.
- `matched-skill-context` Matched skill context.
- `related-task-context` Related task context.
- `indexed-ticket-lookup` A ticket-number lookup finds candidates with `lower(ticketNumber)` instead of a case-insensitive scan of every task, then returns the same ticket (`htpr-8977-indexed-ticket-lookup` retired ON).
- `materialized-ticket-lookup` That candidate query is a materialized step, so the lower(ticketNumber) index is used before the database has statistics for it. The returned ticket does not change. `htpr-8977-materialized-ticket-lookup` is retired ON.
- `strict-list-filters` List reads refuse a bad filter with a 400 that names the field, instead of a 500 or a silently ignored filter. The shared checks are in `src/lib/mcp/registry/list-params.ts`. On MCP `GET` routes, `src/lib/mcp/routeQuery.ts` refuses ticket, board, column, comment and attachment id filters that start as a number but are not an integer from 1 to 2147483647. The task list refuses a `limit` outside 1 to 100 instead of clamping it, and so do task search (1 to 50) and the comment list (1 to 100). `src/lib/mcp/routeWrapper.ts` refuses a NUL character in any query value or JSON body field with a 400 that names the field, and turns an unexpected error into a 500 problem reply with a request id (`tests/htpr-11441-nul-and-rest-errors.test.cjs`). Its 401 replies always point at `/.well-known/oauth-protected-resource` under the realm `Hypertask API`, and add `error="invalid_token"` only for a rejected token (`tests/htpr-11481-update-dry-run-and-comments.test.cjs`). The comment list and view list refuse a negative, half-numeric or oversized `offset`. The time report refuses a bad or blank `from`, `to`, `board`, `user`, `team` or `running`, a `from` after `to`, and answers 403 for a `board` the caller cannot open (`tests/htpr-11458-strict-task-writes.test.cjs`); task search refuses a bad `section_id`, `priority` or `has_due_date`, reports the same `total` at every page size and sets `partial` past 100 candidates; labels, my tasks and next tasks refuse a `limit` outside 1 to 100 (`tests/htpr-11454-time-and-search-filters.test.cjs`). Proof: `tests/htpr-11240-id-caps-and-error-masking.test.cjs`.

## How to get to it (user POV)

- AI clients (claude.ai connector, Claude Code, Cursor) call `POST https://app.hypertask.ai/mcp` with their own bearer token.
- `tools/call` on `hypertask_tasks` with `action: "get"` and `input.ticket_number`, `input.task_id`, or `input.project_id` + `input.unique_index`.
- Guided start: `hypertask_user_context` with `action: "hello"` via `tools/call` in MCP v2 (consolidated tools, on for Everyone), or legacy `hypertask_hello`; also `GET /api/mcp/hello` (`htpr-7519-login-guided-start` retired ON).
- The legacy tool name `hypertask_get_tasks` takes the same fields at the top level when a client still lists it.
- Ticket-number get, and opening a ticket by its number, share `src/lib/mcp/tasks/resolveTask.ts`. Prefix-alias lookup there is always on (`htpr-6868-ticket-prefix` retired in Bulk Sweep 19). A lookup by `task_id` does not use the indexed lookup.

## Driving it with agent-browser

1. Doctor: confirm the merge deployment succeeded and a QA account is signed in on `/my-tasks`. That route prints the visible title text `My Tasks` above `[data-testid="my-tasks-list"]`; it never prints this feature page's heading or a help page heading. A read-only sign-in check opens `/my-tasks`, clicks the real `Sort My Tasks` button, and expects the visible text `My Tasks`; it fails if the route, the title, the toolbar button, or the list shell is gone. Never expect the page heading, a documentation title, or help wording on `/my-tasks`.
2. Use an agent or QA account's own bearer token, never Valentin's. Send `tools/list`, then `tools/call` with a unique user agent.
3. Call `get` with `ticket_number` as one string (`"HTPR-1234"`) and as a list (`["HTPR-1234"]`); both must return the ticket. A success result carries no `isError` key; assert on the returned task. A refusal carries `isError: true` and a message at HTTP 200.
4. Call `get` with `task_id` as one number and as a list.
5. Call `get` with a malformed ticket number and with no identifier; both must return a readable validation error, not a 500.
6. For hello, use a QA agent of account 985. Compare MCP and GET responses: `agent: {id, displayName}` (or `agent: null` for a user token), and `startBoard: {id, title, boardUrl}`. Require the newest board across all visible boards, not only the first 50; a missing title falls back to the board short name. Use existing fixtures; record an unavailable >50-board or untitled-board case as `UNREACHABLE`.
7. Check every `nextSteps` entry has a CLI command plus a tool name and arguments accepted by the `tools/list` catalog returned to that same credential. With MCP v2 on, require `hypertask_tasks` with `{"action":"list","input":{"project_id":ID}}`, `hypertask_tasks` with `{"action":"create","input":{"project_id":ID,"title":"My first task"}}`, and `hypertask_projects` with `{"action":"playbook","input":{"project_id":ID}}`. Legacy catalogs use `hypertask_list_tasks`, `hypertask_create_task`, and `hypertask_get_board_playbook` with top-level arguments. Write agents get 3 steps; read-only agents get 2, list and playbook, with no create. If hello or `tools/list` exposes the agent role, require the matching count; otherwise accept 2 or 3 but always require list and playbook. Without a board, require `startBoard: null` and empty `nextSteps`. Never execute the create step against production.
8. Reuse the read-only login/hello script and env inputs in [CLI login](cli-install.md). Never print tokens; CLI runs need a temporary `HOME`. The script checks the same-credential catalog, action/input shapes, role-dependent counts and login completion within 5 s. The CLI prints the server's steps and waits at most about 1.5 s for the guide; timeout prints the old saved output. With no board, `--human` says "No board yet. Create one in your Hypertask web app." Check user-token and board-selection cases separately.

### Indexed and materialized ticket lookup

Look up one existing QA ticket by `ticket_number` through `hypertask_tasks` with `action: "get"`, and open that same number in the app. Both return that ticket. Repeat with different letter casing. A number that matches two accessible boards, and no `project_id`, returns HTTP 400 with code `ambiguous_ticket_number` and tells the caller to provide `project_id` on the REST route `GET /api/mcp/tasks`. Through `tools/call` the same refusal arrives as HTTP 200 with `isError: true` and only the message text.

Candidates come from `lower("ticketNumber") = lower(...)`. A number that contains `\`, `%`, or `_` uses `ILIKE` instead. The query reads at most 9 ids. More than 8 candidates, or a candidate query that fails, falls back to the older case-insensitive match. Zero candidates skip the live-task scan and still check old ticket-number aliases.

The equality lookup runs inside a materialized step first. Wildcard numbers stay on the `ILIKE` query. Do not create a ticket to force two matches. Record an unavailable second match as UNREACHABLE.

### Strict list filters

With a QA bearer token, require 400 and the field name for `GET /api/mcp/tasks?project_id=999999999999`, the same route with `has_due_date=1`, `created_by=abc`, `sort_by=bogus` or `limit=101`, `GET /api/mcp/projects?limit=abc`, and `GET /api/mcp/comments?task_id=<readable ticket>` with `limit=0`, `limit=101` or `sort_order=bogus`. Also require 400 for `GET /api/mcp/tasks/search?q=x&limit=51`, `GET /api/mcp/comments?task_id=abc` and `GET /api/mcp/projects?query=a%00b`. Also require 400 for `GET /api/mcp/time/report?from=2026-12-10&to=2026-12-01`, `?from=` and `?team=abc`. Repeat each route with valid or blank values and require 200, except a blank task list `limit` and blank time report filters, which are refused. The `detail` field repeats the specific `message`, never a bare `Validation error`. `hypertask_sections` `get` with `limit: 500` still succeeds and returns at most 100 tasks. Local proof: `node --test tests/htpr-11093-strict-list-parsers.test.cjs`.

### Unknown input field guidance

On REST, `POST /api/mcp/tasks/create` and `POST /api/mcp/tasks/update` with `dry_run: true` and `prioritty: "high"` return 400, name `prioritty` and suggest `priority`. The same dry run with `section_id` or `sectionId` returns 200 and shows the column under `would`.

An update dry run refuses what the real update refuses before it writes: a ticket you cannot open is 404, a column that is missing or on another board is 400 naming `sectionId`, and a missing parent is 404 naming `parent_task_id`. The refusal has `valid: false`. `POST /api/mcp/comments` refuses an unknown field with 400, with or without `dry_run: true`.

Call `hypertask_comments` with `action: "add"` and `input: { task_id: <readable ticket>, contnet: "probe" }`.
The call must refuse without saving (`htpr-7934-nearest-field-hint` retired ON).
Its original unsupported-field sentence is followed by `Did you mean text?`.
Repeat with `comment`, an unrelated invented key, and a valid `action: "list"`
request for the same ticket. The unrelated key keeps the original sentence;
the valid read succeeds. Local tests cover renamed-field
hint coexistence. Never send a valid comment-add probe on a real ticket.

## Gotchas

- The wire schema (`getGetTasksBaseSchema`) and the service schema (`createTaskIdentificationArraySchema`) drift apart: one accepts a shape the other rejects (HTPR-7206).
- `tools/call` refusals return HTTP 200, so a 200 is not a pass; read `isError` and the message.
- A `z.transform` or `z.preprocess` in the wire schema breaks `z.toJSONSchema` for `tools/list`.
- Hello picks from only the first board page, or suggests legacy tools absent from that credential's MCP v2 catalog.
- The tool description promises a shape the schema rejects; AI clients follow the description first.
- A ticket number that contains `%`, `_`, or `\` does not use the materialized step.
- More than 8 candidate ids, or a failed candidate query, uses the older scan. An empty candidate list does not.

### What proof to collect

- The JSON-RPC request arguments, HTTP status, `isError` and a bounded excerpt of each response, without tokens.
- For hello, redacted identity, board and next-step payloads from both transports, the same-credential catalog comparison.
- Account or agent identity used, merge sha and deployment success, and the local test results.

### Automated evidence

`node --test tests/get-tasks-single-identifier.test.cjs` checks scalar and list ticket identifiers, numeric task ids, invalid or missing identifiers, and wire-schema JSON conversion.
`node --test tests/htpr-7519-hello-guided-start.test.cjs` checks hello identity, role/catalog-aware next steps, title fallback, and newest-board selection beyond the first 50 with mocked storage.

### Matched skill context

For a private QA ticket, include a harmless `/slug` or a declared
trigger phrase in its description or comment. Read it through CLI task
get and MCP `hypertask_tasks` get, including concise output. Require
`skill_context.active_skills` to contain the complete matching body and
`summary` to name its slug. Read comments and task context too. Disabled
skills must report `status: disabled` in skill list/get and never match.
Verify an inaccessible board's skill body never appears. Matching is always on
(`htpr-7757-mcp-skill-context` retired ON) and request-local, without persistent modes.
Use only QA-owned fixtures, and remove them afterward.

### Cleanup

Read-only calls. No board writes or fixtures.

### Related task context

Use existing QA-owned tasks with incoming and outgoing relations, a visible
agent assignee, and recent agent activity. Read only: call
`GET /api/mcp/tasks/context?task_id=<id>&project_id=<id>` with the QA
credential, then repeat with `summary=true`. Check each accessible related task
has its direction, section, assignees, and up to five newest `agentActivities`.
Check inaccessible and deleted related tasks are absent. Repeat with a scoped
agent credential and confirm no outside-board task or private agent name leaks.
Record unavailable fixtures as `UNREACHABLE`; never create or change tickets.

- Request IDs and code search: `src/app/mcp/route.ts`, `src/app/api/[...notFound]/route.ts`, and `src/proxy.ts` attach `X-Request-Id` on MCP, 404, and 405 replies; the `/.well-known/oauth-authorization-server` and `/.well-known/oauth-protected-resource` routes answer POST, PUT, PATCH and DELETE with a 405 problem reply that carries `Allow` and `X-Request-Id`; `src/lib/mcp-server/code-search.ts` ranks unfollow phrases accurately, sends "who is waiting on me" to `hypertask_inbox` `list` with `waiting_on: "me"`, and answers "restore a deleted ticket" with no tool, because only a person can restore from Trash. It also answers emoji reaction, delete team, delete label and ownership transfer requests with no tool, and a request to remove a file returns only `hypertask_attachments` with a note that no tool deletes files. `src/lib/mcp-server/search-phrases.ts` holds the "waiting on me" phrase for both searches, so `hypertask_search_tools` on `/mcp?tools=meta` also ranks `hypertask_inbox` first.
- Safety hints: `src/lib/mcp-server/tool-annotations.ts` sets the hints of every listed tool, Code Mode and chat included. Prove it with `tools/list`: each tool carries `readOnlyHint`, `destructiveHint`, `idempotentHint` and `openWorldHint`.
- Script cap: `src/lib/mcp-server/code-mode.ts` allows one caller 2 Code Mode scripts at once across all server instances. Prove it with three overlapping `hypertask_code_query` calls: one returns `too_many_concurrent_scripts`.
- Failed scripts: a failed `hypertask_code_execute` that started a call says "Finished writes are not rolled back"; a failed `hypertask_code_query` does not, because it cannot write. Prove it by running `await hypertask.projects.list(); throw new Error('probe')` through both tools and comparing the first text item. Local proof: `tests/htpr-11171-code-mode-query.test.cjs`.
