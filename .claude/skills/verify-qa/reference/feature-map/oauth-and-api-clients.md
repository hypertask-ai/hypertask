# OAuth and API clients

## Sub-features

- `oauth-consent` OAuth and API clients surface.
- `oauth-success` OAuth and API clients surface.
- `connect-settings` OAuth and API clients surface.

## How to get to it (user POV)

OAuth: `/oauth/login`, `/oauth/consent`, `/oauth/success` (`login.md`). Connect tab: MCP, CLI, REST API, management keys, developer access (`settingsNavigation.ts:189-209`). Device login: `/cli-auth` (`desktop-login.md`). Token exchange: `src/app/oauth/token/route.ts` (issues rotating refresh tokens and 1-hour access tokens to registered non-agent clients when enabled; agent grants stay excluded). Discovery metadata: `src/app/.well-known/oauth-authorization-server/route.ts` (advertises `refresh_token` when enabled, and answers `GET` and `OPTIONS` with open CORS headers so browser-based clients can read it). A wrong method on `/oauth/token`, `/oauth/register`, `/oauth/revoke` or an App Router `/api/*` route that exports only the methods it supports gets a 405 `application/problem+json` reply with `Allow` and `X-Request-Id` from `src/proxy.ts`. `POST`, `PUT`, `PATCH` and `DELETE` on the two discovery routes (the second is `src/app/.well-known/oauth-protected-resource/route.ts`) get the same kind of 405 reply from the route itself, with `Allow: GET, HEAD, OPTIONS`, while `htpr-11255-oauth-discovery-405` is on (default Everyone). Off sends an empty 405. The path-suffixed copy, `src/app/.well-known/oauth-protected-resource/mcp/route.ts`, does the same while both that flag and `htpr-11407-oauth-mcp-resource-405` are on (default Everyone). Agent grant binding: `src/app/api/oauth/authorization-code/agent/route.ts`.

## Driving it with agent-browser

`agent-browser` or `ht-verify`, headless, `https://app.hypertask.ai/...?realtime=on`, QA state `~/.config/hypertask-videos/storageState-qa.json`.

Signed out, `/oauth/login?returnTo=%2Finbox` must land on `/login?returnTo=%2Finbox`. Open `/oauth/consent` without token: **Connection request expired**. Open `/settings/mcp` and `/settings/api` signed in; read the "Token" and "Connected Clients" cards (with "Read the MCP docs") on `/settings/mcp`, and "Authentication" and "Documentation" on `/settings/api`, without minting or revoking tokens.

## Gotchas

Never complete a live OAuth grant or revoke production tokens. MCP revoke button had a GUI bug (HTPR-9515); prefer read-only.

### What proof to collect

Screenshot the primary heading and one representative control at 1440x900 and 390x844 when the layout differs. Save the URL, account, and flag mode when a flag gates the control.

### Cleanup

Archive or delete only fixtures this check created. Leave production boards unchanged on read-only passes.
