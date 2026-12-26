# Write idempotency

## Sub-features
- Replay: a repeated `POST /api/mcp/tasks/create` with the same `Idempotency-Key` and body returns the first task with `idempotent_replayed: true`.
- Cleanup: `POST /api/mcp/tasks/delete` removes the temporary task, and a read by id no longer finds it.

## How to get to it (user POV)
An agent whose create request timed out sends it again with the same `Idempotency-Key` and gets the original ticket, not a second one.

## Driving it with ht-verify-api
`ht-verify-api drive write-idempotency --base-url <url> --out .evidence/HTPR-N [--board <sandbox id>]` sends two creates, counts the tasks with that title on the board, then deletes every task it made.

## Gotchas
- The default board is QA Sandbox 7049. Boards 15 and 4060 exit 2 before any request. Your agent must be a member of the board.
- The body is part of the replay key. The same key with a different body creates a second task.
- Redis holds the replay record. If Redis is down the server creates a duplicate, the drive fails, and both tasks are still deleted.
- If a cleanup check fails, its `taskId` names the ticket to delete by hand.
