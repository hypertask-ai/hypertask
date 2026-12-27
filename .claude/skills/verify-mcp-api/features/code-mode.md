# Code Mode

## Sub-features
- `hypertask_code_search` ranks the tools the caller can use for an everyday phrase and returns `matchedActions` with compact `inputFields`. The whole result stays under 8 KB.
- `hypertask_code_execute` runs an async JavaScript body whose only capability is `hypertask.call`. Limits: 25 calls, 5 seconds, 250 ms of script CPU, 16 MiB.
- `hypertask_code_query` is the read-only twin of execute: it refuses every action not marked `read_only` before it starts, and runs up to 4 reads at once.
- One caller can run 2 scripts at once; a third is refused with `too_many_concurrent_scripts`.
- Lean mode: `?mode=code` or `X-MCP-Mode: code` lists only the three Code Mode tools; `hypertask.call` keeps the full caller catalog. Sandbox caps: 16 KiB code, 256 KiB JSON, 256 KiB stack.

## How to get to it (user POV)
An MCP client lists tools on `/mcp`. The three tools appear only when the `htpr-9816-mcp-code-mode` flag is on for the caller.

## Driving it with ht-verify-api
`ht-verify-api drive code-mode --base-url <url> --out .evidence/HTPR-N` runs the phrases in `data/search-battery.json`, checks the expected tool and action, and lists `misses` and any answer at or over 8,192 bytes. Phrases in `negatedQueries` fail the drive if a top 3 result offers delete or archive. Execute must return `{ "result": 2 }`, list a board and then its tasks, reach no blocked global, refuse call 26, return a script's own error, and stop `while(true){}` within 2 seconds with a CPU error. Both lean routes must list exactly three tools under 4,096 bytes.

## Gotchas
- If the flag is off for the caller, the drive fails with `exposed: false, executed: false`, because nothing was proven.
- The multi-step read needs at least one board the token can see.
- Execute is not a transaction. Never prove a write through it on a customer board.
- The CPU error needs `htpr-10657-mcp-abuse-limits` on for the caller. With it off, the loop runs until the 5 second timeout and the check fails.
- Recursive Code Mode calls are refused by design.
