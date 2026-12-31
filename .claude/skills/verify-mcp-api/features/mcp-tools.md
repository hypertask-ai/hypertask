# MCP tools

## Sub-features
- `initialize` echoes a supported `protocolVersion` (`2026-07-28`, `2025-11-25` or `2025-03-26`; the default is `2025-03-26`).
- `tools/list` returns the tools the caller is allowed to use, each with an object `inputSchema`.
- `tools/call` runs one tool. A tool error comes back as `result.isError`, not as an HTTP error.
- `hypertask_time` takes only the fields of its action. `report` refuses `date`, `minutes`, `note` and `timezone_offset_minutes`, and points `date` at `from` and `to`.
- `?tools=meta` search and describe cover `hypertask_chat_inbox` and `hypertask_chat_reply` for an agent token.

## How to get to it (user POV)
A client such as Claude, Cursor or Codex adds `https://mcp.hypertask.ai/mcp` (the same route also answers on `app.hypertask.ai/mcp`) as a remote MCP server and signs in with OAuth or an agent token.

## Driving it with ht-verify-api
`ht-verify-api drive mcp-tools --base-url <url> --out .evidence/HTPR-N` saves the tool count, any tool names whose schema is not an object, `bytes` and `estimatedTokens` (bytes / 4) for three list modes, and `requested`, `returned` and `claimed` for three protocol versions.

## Gotchas
- An older version in reply to `2025-06-18` is legal negotiation. It shows as `claimed: false`, not as a failure.
- `honored: false` means `?tools=meta` returned the ordinary catalog. Only the default list has a cap: 115,000 bytes. Tighten it to 60,000 once HTPR-10886 is live.
- The server is stateless. Send every call as a `POST` with the bearer. No session id is needed. Without a token, every method gets 401.
- `Accept: text/event-stream` alone gets an SSE body. The helper sends both JSON and SSE types.
- Deferred catalogs list short schemas. They still have to be `type: object`.
