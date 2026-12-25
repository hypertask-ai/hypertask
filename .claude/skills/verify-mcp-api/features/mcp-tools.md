# MCP tools

## Sub-features
- `initialize` echoes a supported `protocolVersion` (`2026-07-28`, `2025-11-25` or `2025-03-26`; the default is `2025-03-26`).
- `tools/list` returns the tools the caller is allowed to use, each with an object `inputSchema`.
- `tools/call` runs one tool. A tool error comes back as `result.isError`, not as an HTTP error.

## How to get to it (user POV)
A client such as Claude, Cursor or Codex adds `https://mcp.hypertask.ai/mcp` (the same route also answers on `app.hypertask.ai/mcp`) as a remote MCP server and signs in with OAuth or an agent token.

## Driving it with ht-verify-api
`ht-verify-api drive mcp-tools --base-url <url> --out .evidence/HTPR-N`

| Check | Evidence fields |
|---|---|
| `protocol <version> negotiation` | `requested`, `returned`, `claimed` |
| `protocol 2026-07-28 server/discover` | `supportedVersions`, `rpcError`; runs only when the version was claimed |
| `tools/list size default`, `meta`, `code` | `route`, `count`, `bytes`, `estimatedTokens` (bytes / 4), and `honored` for `meta` |
| `tools/list schemas`, `tool annotations` | `badSchemas`, `missing`, `contradictory` |
| `redacted error: <case>` | `errored`, `leaks` (caller token, canary secret, stack trace, secret pattern) |

## Gotchas
- An older version in reply to `2025-06-18` is legal negotiation. It shows as `claimed: false`, not as a failure.
- `honored: false` means `?tools=meta` returned the ordinary catalog. The size is still the real one.
- Tool list sizes are reported, not capped. The lean cap lives in `code-mode`.
- The server is stateless. Send every call as a `POST` with the bearer. No session id is needed. Without a token, every method gets 401.
- `Accept: text/event-stream` alone gets an SSE body. The helper sends both JSON and SSE types.
- Deferred catalogs list short schemas. They still have to be `type: object`.
