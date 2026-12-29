# MCP and CLI rate limits

## Sub-features

- `per-token-window` `src/lib/mcp/auth/rateLimit.ts` hashes the bearer token and counts calls in the current 60-second window from `src/lib/mcp/rateLimitDecision.ts`. A caller over its budget gets 429 with `Retry-After` seconds, never more than 60.
- `standard-budget` A human token gets 600 MCP calls a minute.
- `agent-budget` An agent JWT or an `htk_` CLI token gets 2400 MCP calls a minute.
- `budget-override` `MCP_RATE_LIMIT_PER_MINUTE` and `MCP_AGENT_RATE_LIMIT_PER_MINUTE` win over the defaults.
- `refresh-window` `src/app/api/mcp/token/refresh/route.ts` limits token refreshes per client IP to 120 a minute for a verified token, and `MCP_REFRESH_RATE_LIMIT_PER_MINUTE` overrides that 120. A missing, forged or opaque `htk_` token carries no verified user id, so it gets 10. Its 429 `Retry-After` is read from the live Redis TTL.
- `create-retry-keys` The create routes under `src/app/api` for attachments, escalations, skills, custom fields, agents, agent chat messages and room messages accept `Idempotency-Key`: a retry replays the first answer, a changed body gets 422, and a Redis outage gets 503 with nothing written.
- `evidence-and-key-retry` `POST /api/mcp/tasks/evidence` and `POST /api/mcp/admin/keys` replay a repeated `Idempotency-Key` the same way, and the stored copy of a new management key is encrypted.

## How to get to it (user POV)

- An AI client (claude.ai connector, Claude Code, Cursor, Codex) calls `https://app.hypertask.ai/mcp` (`src/app/mcp`) and reads the public API spec at `src/app/openapi.json` covering `src/app/api` routes with its own bearer token.
- A CLI session runs `hypertask` commands on a host, and each command calls `/mcp` with an `htk_` token or an agent JWT.
- Several sessions on one host share one outbound IP, so they queue behind the refresh window and the per-token window.
- Past the budget the server answers 429, and the client retries after `Retry-After` seconds.

To verify this by API, use only one action: send `GET /api/mcp/hello` with action-level `auth: "agent"`, and expect HTTP `200` with the hello payload. Do not add `POST /api/mcp/token/refresh` to the plan: an agent access token is not a refresh token, so that route answers HTTP `401` and proves nothing about the rate limits.

## Driving it with agent-browser

1. Doctor: confirm the merge deployment succeeded for the merge head.
2. Use account 985's agent token, never Valentin's. Send `GET https://app.hypertask.ai/api/mcp/hello` with `Authorization: Bearer <agent token>`. The call runs in the agent tier, so the 2400 budget applies and the limiter is the only thing that can refuse it.
3. Require HTTP 200 with the hello payload. A 429 means the window is already spent; wait the `Retry-After` seconds and repeat once.
4. Only when a throwaway token is available, repeat the same call past the budget and require 429 with `Retry-After` between 1 and 60. Never run the overflow probe on the shared agent token in production.

## Gotchas

- With `htpr-10873-rate-limit-headers` on, a 429 from `/api/mcp/*` or `/api/v1/*` is `application/problem+json` with `success: false`, `error`, `message` and `code: "rate_limit_exceeded"`.
- `PUT`, `PATCH` and `DELETE` on `/mcp` (`src/app/mcp`) answer 405 `application/problem+json` with `Allow: POST, OPTIONS` before sign-in, so they never spend the rate budget.
- A 429 from `/mcp` is JSON-RPC error `-32029`, `Rate limit exceeded. Retry in <N> seconds.`, with `Retry-After`. With `htpr-10873-rate-limit-headers` off, `/api/mcp/*` and `/api/v1/*` carry `{"message":"Rate limit exceeded. Please slow down and try again shortly."}`. A 429 from the refresh route carries `{"error":"Too many requests. Please try again in a moment."}`.
- With `htpr-10896-shared-agent-rate-limit` on, `htk_` tokens and agent JWTs count in shared Redis across instances. Off, after a failed sign-in, or when Redis fails, each server process keeps its own count.
- The agent tier is chosen from the resolved auth context or the `htk_` prefix. An agent token that fails to resolve falls back to the standard budget.
- The MCP rate limit counts against the exact shared counter; the fast approximate path is gone (`htpr-7462-mcp-ratelimit-exact-count` retired; always on).
- Raising budgets with the env vars on production is a live traffic change.
