# Auth and OAuth discovery

## Sub-features
- Protected resource metadata: `GET /.well-known/oauth-protected-resource` returns `resource`, `authorization_servers`, `scopes_supported` and `bearer_methods_supported`.
- Challenge: `/mcp` without a valid bearer returns 401 with `WWW-Authenticate: Bearer realm="hypertask-mcp", error="invalid_token", resource_metadata="..."`.
- Authorization server metadata: `GET` and `OPTIONS /.well-known/oauth-authorization-server` send `Access-Control-Allow-Origin: *`; `GET /oauth/token` returns 405 `application/problem+json` with `Allow: OPTIONS, POST`.

## How to get to it (user POV)
An MCP client that connects without a token reads the challenge, then follows `resource_metadata` to start OAuth against `https://app.hypertask.ai`.

## Driving it with ht-verify-api
`ht-verify-api drive auth-oauth --base-url <url> --out .evidence/HTPR-N` needs no token. It saves the metadata fields and the challenge header.

## Gotchas
- `resource` follows the request origin only for allowed hosts. Any other host falls back to `NEXT_PUBLIC_MCP_SERVER_URL` or `https://mcp.hypertask.ai/mcp`.
- Never finish an OAuth consent in a browser as Valentin. Proving the full consent flow needs a QA identity and verify-hypertask.
