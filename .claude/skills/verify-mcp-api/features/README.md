# API and MCP feature map

One file per surface an agent or MCP client touches. Each file uses the same four sections.

- [REST tasks and boards](rest-tasks-boards.md): `/api/mcp/projects`, `/api/mcp/tasks`, `/api/mcp/tasks/mine`
- [MCP tools](mcp-tools.md): `POST /mcp` `initialize` and `tools/list`
- [Auth and OAuth discovery](auth-oauth.md): `/.well-known/oauth-protected-resource` and the 401 challenge
- [Code Mode](code-mode.md): `hypertask_code_search` and `hypertask_code_execute`
- [Rate limit headers](rate-limit-headers.md): rate-limit and `Server-Timing` headers on REST 200 responses
- [Write idempotency](write-idempotency.md): `Idempotency-Key` on `POST /api/mcp/tasks/create`, sandbox boards only
