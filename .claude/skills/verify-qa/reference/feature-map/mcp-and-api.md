
- Request IDs and code search: `src/app/mcp/route.ts`, `src/app/api/[...notFound]/route.ts`, and `src/proxy.ts` attach `X-Request-Id` on MCP, 404, and 405 replies; `src/lib/mcp-server/code-search.ts` ranks restore and unfollow phrases accurately.
