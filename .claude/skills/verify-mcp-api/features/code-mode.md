# Code Mode

## Sub-features
- `hypertask_code_search` ranks the tools the caller can use for an everyday phrase and returns `matchedActions` with compact `inputFields`. The whole result stays under 8 KB.
- `hypertask_code_execute` runs an async JavaScript body whose only capability is `hypertask.call`. Limits: 25 calls, 5 seconds, 250 ms of script CPU, 16 MiB.
- Lean two-tool mode: `?mode=code` or `X-MCP-Mode: code` lists only `hypertask_code_search` and `hypertask_code_execute`; `hypertask.call` keeps the full caller catalog. Sandbox caps: 16 KiB code, 256 KiB JSON, 256 KiB stack.

## How to get to it (user POV)
An MCP client lists tools on `/mcp`. Both tools appear only when the `htpr-9816-mcp-code-mode` flag is on for the caller.

## Driving it with ht-verify-api
`ht-verify-api drive code-mode --base-url <url> --out .evidence/HTPR-N` reports `exposed`. When the tools are listed, it searches `tasks` and executes `return 1 + 1`, which must return `{ "result": 2 }`. It also sends `tools/list` with `X-MCP-Mode: code` and checks it returns exactly those two tools.

## Gotchas
- If the flag is off, the drive passes with `exposed: false, executed: false`. A ticket that needs Code Mode must treat that as unproven.
- Execute is not a transaction. Never prove a write through it on a customer board.
- Recursive Code Mode calls are refused by design.
