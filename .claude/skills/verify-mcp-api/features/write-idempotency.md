# Write idempotency

## Sub-features
- Replay: a repeated `POST /api/mcp/tasks/create` with the same `Idempotency-Key` and body returns the first task with `idempotent_replayed: true`.
- Cleanup: `POST /api/mcp/tasks/delete` removes the temporary task, and a read by id no longer finds it.

## How to get to it (user POV)
An agent whose create request timed out sends it again with the same `Idempotency-Key` and gets the original ticket, not a second one.

## Driving it with ht-verify-api
`ht-verify-api drive write-idempotency --base-url <url> --out .evidence/HTPR-N [--board <sandbox id>]` sends two creates, sends a third with the same key and another description, checks its 422, code and `application/problem+json` type, counts the tasks with that title on the board, then deletes every task it made.

## Gotchas
- The default board is QA Sandbox 7049. Boards 15 and 4060 exit 2 before any request. Your agent must be a member of the board.
- The same key with a different body gets 422 `idempotency_key_mismatch` and creates nothing, both while the first create runs and after it finishes.
- Redis holds the replay record. If Redis is down a create with an `Idempotency-Key` gets 503 `idempotency_store_unavailable` with `Retry-After: 2` and creates nothing. Creates without the header still work, and so do MCP tool calls, whose key the server derives itself.
- If a cleanup check fails, its `taskId` names the ticket to delete by hand.
