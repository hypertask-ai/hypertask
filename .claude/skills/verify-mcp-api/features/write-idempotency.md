# Write idempotency

## Sub-features
- `POST /api/mcp/tasks/create` and `POST /api/mcp/comments` accept an `Idempotency-Key` header.
- The same key with the same body returns the first result with `idempotent_replayed: true` and creates nothing.

## How to get to it (user POV)
An agent whose request timed out sends it again with the same key and must not create a second task or comment.

## Driving it with ht-verify-api
`ht-verify-api drive write-idempotency --project <sandbox-project-id> --base-url <url> --out .evidence/HTPR-N`

| Check | Evidence fields |
|---|---|
| `create probe task`, `add probe comment` | `taskId`; `commentId`, `routedTo` |
| `task replay returns the same id`, `comment replay returns the same id` | the first id, `replayId`, `replayed` |
| `task replay made no duplicate`, `comment replay made no duplicate` | `matches`, which must hold one id |
| `REST read-back`, `MCP read-back` | `found` |
| `cleanup trashed every probe task` | `title`, `trashed`, `leftovers`, `deleteStatuses`, `errors` |

## Gotchas
- This is the only drive that writes. It refuses to start without `--project`, and it has no default board.
- The token's agent must be a member of the board with write access.
- The body is part of the idempotency key. A changed body with the same key creates a new task.
- The comment uses `kind: "qa"`. An agent comment without a kind goes to the agent log and has no comment id.
- The probe marker is digits only. The server refuses agent comments that contain something like a commit id, and a UUID counts as one.
- Cleanup waits out a 429 up to three times.
- Cleanup trashes the task, and its comment goes with it. It also trashes a duplicate if a replay made one.
