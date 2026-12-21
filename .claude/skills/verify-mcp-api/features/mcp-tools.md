# MCP tools

## Sub-features
- `initialize` echoes a supported `protocolVersion` (`2026-07-28`, `2025-11-25` or `2025-03-26`; the default is `2025-03-26`).
- `tools/list` returns the tools the caller is allowed to use, each with an object `inputSchema`.
- `tools/call` runs one tool. A tool error comes back as `result.isError`, not as an HTTP error.

## How to get to it (user POV)
A client such as Claude, Cursor or Codex adds `https://mcp.hypertask.ai/mcp` (the same route also answers on `app.hypertask.ai/mcp`) as a remote MCP server and signs in with OAuth or an agent token.

## Driving it with ht-verify-api
`ht-verify-api drive mcp-tools --base-url <url> --out .evidence/HTPR-N` saves the tool count, the protocol version and any tool names whose schema is not an object.

## Gotchas
- The server is stateless. Send every call as a `POST` with the bearer. No session id is needed. Without a token, every method gets 401.
- `Accept: text/event-stream` alone gets an SSE body. The helper sends both JSON and SSE types.
- Deferred catalogs list short schemas. They still have to be `type: object`.
