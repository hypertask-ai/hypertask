# Rate limit headers

## Sub-features
- REST 200 responses must carry `RateLimit-Limit` or `X-RateLimit-Limit`.
- With `htpr-10873-rate-limit-headers` on, 200 and 429 replies carry `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset`. Reset is the epoch second when the 60-second window ends.
- `/mcp` 200 replies carry the same three headers when `htpr-10657-mcp-abuse-limits` and `htpr-10873-rate-limit-headers` are both on for the caller.
- `Server-Timing` breaks the server time into phases such as `auth`, `auth_db`, `ratelimit`, `handler` and `total`.

## How to get to it (user POV)
An agent reads these headers to slow down before it gets a 429.

## Driving it with ht-verify-api
`ht-verify-api drive rate-limit-headers --base-url <url> --out .evidence/HTPR-N` sends three sequential `GET`s to each of `/api/mcp/projects`, `/api/mcp/tasks?limit=5` and `/api/mcp/tasks/mine?limit=5`.

| Field | Meaning |
|---|---|
| `missingLimit` | how many samples had no limit header; anything above 0 fails the check |
| `rateLimitHeaders` | the exact headers on each sample; `{}` means none were sent |
| `serverTiming` | phase durations in ms for each sample |
| `clientMs` | full round trip of each sample |

## Gotchas
- `ok` means every sample answered 200 with a limit header. `Retry-After` alone does not count, because the server sends it only on a 429.
- The drive is red for a caller outside the flag's audience. While the flag is at Owner + QA, use a QA agent token. Never loosen the check.
- With `htpr-10896-shared-agent-rate-limit` on, agent calls share one Redis counter and `Remaining` only falls within a window. Off, or while Redis is down, each server instance counts alone and it can rise. Make `remainingIncreases` fail once the flag is at Everyone.
- An opaque `htk_` key names no user before sign-in, so direct REST calls with one get the headers only at Everyone.
- Three samples show the shape of a response, not a latency baseline.
- `clientMs` includes the network from this machine. Compare `total` between runs instead.
