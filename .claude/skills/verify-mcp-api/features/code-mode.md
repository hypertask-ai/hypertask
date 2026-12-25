# Code Mode

## Sub-features
- `hypertask_code_search` returns the specs and input schemas of the tools the caller can use.
- `hypertask_code_execute` runs an async JavaScript body whose only capability is `hypertask.call`. Limits: 25 calls, 5 seconds, 16 MiB.
- Lean two-tool mode: `?mode=code` or `X-MCP-Mode: code` lists only `hypertask_code_search` and `hypertask_code_execute`; `hypertask.call` keeps the full caller catalog. Sandbox caps: 16 KiB code, 256 KiB JSON, 256 KiB stack.

## How to get to it (user POV)
An MCP client lists tools on `/mcp`. Both tools appear only when the `htpr-9816-mcp-code-mode` flag is on for the caller.

## Driving it with ht-verify-api
`ht-verify-api drive code-mode --base-url <url> --out .evidence/HTPR-N`

| Check | Evidence fields |
|---|---|
| `lean code mode via ?mode=code`, `via X-MCP-Mode` | `tools`, `bytes`, `estimatedTokens`, `limitBytes` 4096 |
| `code search top-3 hit rate` | `phrases`, `hits`, `hitRate`, `required` 0.95, `misses` |
| `code search responses under byte cap` | `maxBytes`, `limitBytes` 8192, `oversized`, and `results` per query |
| `code execute multi-step read` | `result.steps` must be 2: list boards, then list that board's tasks |
| `code execute sandbox isolation` | `globals`, `reached` (must be empty) |
| `code execute call cap` | `result.accepted` must be 25, then a refusal |
| `code execute reports errors` | `leaks`; the script's own error message must come back |

## Gotchas
- Searches use the default limit, so the sizes match what an agent pays.
- The multi-step read needs at least one board the token can see.
- The cap probe calls a tool that does not exist, so it costs no board reads.
- If the flag is off, the drive passes with `exposed: false, executed: false`. A ticket that needs Code Mode must treat that as unproven.
- Execute is not a transaction. Never prove a write through it on a customer board.
- Recursive Code Mode calls are refused by design.
