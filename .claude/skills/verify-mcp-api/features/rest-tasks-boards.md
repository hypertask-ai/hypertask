# REST tasks and boards

## Sub-features
- Board list: `GET /api/mcp/projects` returns `{ success, projects }`.
- Task list: `GET /api/mcp/tasks?limit=5` returns `{ success, tasks }`, newest updated first.
- My tasks: `GET /api/mcp/tasks/mine?limit=5` returns `{ success, total, boards }` for the token's agent or user.
- Paging: a full page carries `nextCursor`; pass it back as `cursor`.
- Validation: a bad `sort_order` returns 400 with `success: false`.

## How to get to it (user POV)
An agent sends `Authorization: Bearer <agent token>` to `https://app.hypertask.ai/api/mcp/...`, or uses the `hypertask` CLI, which calls the same routes.

## Driving it with ht-verify-api
`ht-verify-api drive rest-tasks-boards --base-url <url> --out .evidence/HTPR-N`

| Check | Evidence fields |
|---|---|
| `server-timing on tasks list` | `totalMs`, `authDbMs` (null when no lookup ran) |
| `cursor pagination` | `exercised`, `page1`, `page2`, `duplicates`, `descending` |
| `bad sort_order 400`, `missing task 404`, `inaccessible board refused` | `envelope` (`success: false` plus a string `error`), `leaks` |

## Gotchas
- `Server-Timing` is sent only for JWT agent tokens. Opaque `htk_`, `htmk_` and `httk_` tokens skip the wrapper, so the timing check shows `skipped` with them.
- Pagination sorts by `id`. The default `updatedAt` order moves while people work and would show false duplicates.
- `exercised: false` means the token sees fewer than 5 tasks. Treat pagination as unproven.
- An agent token sees only the boards that agent was added to. An empty `projects` array still passes, but the ticket should say it was empty.
- Rate limits return 429. Wait and rerun, and never loop.
