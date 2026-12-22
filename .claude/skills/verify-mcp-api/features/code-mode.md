# Code Mode

## Sub-features
- `hypertask_code_search` returns the specs and input schemas of the tools the caller can use.
- `hypertask_code_execute` runs an async JavaScript body whose only capability is `hypertask.call`. Limits: 25 calls, 5 seconds, 16 MiB.

## How to get to it (user POV)
An MCP client lists tools on `/mcp`. Both tools appear only when the `htpr-9816-mcp-code-mode` flag is on for the caller.

## Driving it with ht-verify-api
`ht-verify-api drive code-mode --base-url <url> --out .evidence/HTPR-N` reports `exposed`. When the tools are listed, it searches `tasks` and executes `return 1 + 1`, which must return `{ "result": 2 }`.

## Gotchas
- If the flag is off, the drive passes with `exposed: false, executed: false`. A ticket that needs Code Mode must treat that as unproven.
- Execute is not a transaction. Never prove a write through it on a customer board.
- Recursive Code Mode calls are refused by design.
