# REST tasks and boards

## Sub-features
- Board list: `GET /api/mcp/projects` returns `{ success, projects }`.
- Task list: `GET /api/mcp/tasks?limit=5` returns `{ success, tasks }`, newest updated first.
- My tasks: `GET /api/mcp/tasks/mine?limit=5` returns `{ success, total, boards }` for the token's agent or user.
- Validation: a bad `limit` on tasks, or a bad `sort_order` on tasks or projects, returns 400 `application/problem+json`.
- Unknown filters: `GET /api/mcp/tasks?ticket=HTPR-1` and `GET /api/mcp/time/report?project_id=15` return 400 with `code: unknown_query_parameter` and name the right parameter. Every other `GET` route does the same, for example `GET /api/mcp/projects?zzbogus=1`.
- Search filters: `GET /api/mcp/tasks/search` returns only tasks in the given `section_id`, and its `total` does not depend on `limit`.
- Inbox: `GET /api/mcp/inbox/list` filters by `project_id`, `task_id`, `user_id` and `state`, and its rows match `InboxItemSummary` in `/openapi.json`.
- Blockers: `GET /api/mcp/inbox/list?waiting_on=me` returns `{ success, blockers, total }`, and its rows match `BlockerItemSummary` in `/openapi.json`.
- Dry run: `POST /api/mcp/tasks/update` with `dry_run: true` returns 404 for a ticket that does not exist.
- Quoted IDs: `POST /api/mcp/tasks/move` with `task_id: "999999999"` returns 400 `invalid_field`, because IDs are numbers.
- Unknown body fields: `POST /api/mcp/tasks/create` and `POST /api/mcp/tasks/update` return 400 for a field they do not know, name it and suggest the closest one, on dry runs too. Both accept `section_id` and `sectionId`.
- Time report filters: `GET /api/mcp/time/report` returns 400 for a blank filter, a `team` that is not a UUID, or a `from` after `to`, and 403 for an active `board` the caller cannot open.
- Wrong method: `DELETE /api/mcp/tasks/move` returns 405 `application/problem+json` with `Allow` and `code: method_not_allowed`.

## How to get to it (user POV)
An agent sends `Authorization: Bearer <agent token>` to `https://app.hypertask.ai/api/mcp/...`, or uses the `hypertask` CLI, which calls the same routes.

## Driving it with ht-verify-api
`ht-verify-api drive rest-tasks-boards --base-url <url> --out .evidence/HTPR-N` proves a 200 with arrays, a 401 without a token, a 400 problem response for every query in `BAD_INPUTS`, a 400 for every route in `BAD_FILTERS`, inbox rows that match the published schema, a stable search total, a board 15 search that stays in one column, the `total` and `auth_db` phases of `Server-Timing`, and no repeated ids across two pages.

## Gotchas
- Search rows carry no `sectionId`, so the drive reads the found tasks back by `task_id`. `exercised: false` on `search section filter` means the token saw no matching board 15 task.
- `rows: 0` on `inbox rows match openapi` means the inbox was empty, so the schema is unproven. `blockedRows` counts the string-id Blocked by you rows.
- `rows: 0` on `blockers match openapi` proves only the empty answer.
- `Server-Timing` is sent only for JWT agent tokens. Opaque `htk_`, `htmk_` and `httk_` tokens show `skipped`.
- Pagination sorts by `id`, because `updatedAt` moves while people work. `exercised: false` means it is unproven.
- An agent token sees only the boards that agent was added to. An empty `projects` array still passes, but the ticket should say it was empty.
- `GET /api/mcp/projects` still answers 200 to `limit=abc` and `limit=0`. Add both to `BAD_INPUTS` once HTPR-11093 is live.
- Rate limits return 429. Wait and rerun, and never loop.
