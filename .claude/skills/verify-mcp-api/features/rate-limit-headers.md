# Rate limit headers

## Sub-features
- REST 200 responses must carry `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset` as integers.
- With `htpr-10873-rate-limit-headers` on, 200 and 429 replies carry `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset`. Reset is the epoch second when the 60-second window ends.
- `Server-Timing` breaks the server time into phases such as `auth`, `auth_db`, `ratelimit`, `handler` and `total`.

## How to get to it (user POV)
An agent reads these headers to slow down before it gets a 429.

## Driving it with ht-verify-api
`ht-verify-api drive rate-limit-headers --base-url <url> --out .evidence/HTPR-N` sends three sequential `GET`s to each of `/api/mcp/projects`, `/api/mcp/tasks?limit=5` and `/api/mcp/tasks/mine?limit=5`.

| Field | Meaning |
|---|---|
| `problems` | what is wrong with each sample's three headers; any entry fails the check |
| `remainingIncreases` | how often `Remaining` rose between samples of one window; reported, never a failure |
| `rateLimitHeaders` | the exact headers on each sample; `{}` means none were sent |
| `serverTiming` | phase durations in ms for each sample |
| `clientMs` | full round trip of each sample |

## Gotchas
- `ok` means every sample answered 200 with all three headers, `Remaining` at or below `Limit`, and `Reset` inside the next 60 seconds, with 5 seconds of clock skew allowed. `Retry-After` alone does not count, because the server sends it only on a 429.
- The drive is red for a caller outside the flag's audience. While the flag is at Owner + QA, use a QA agent token. Never loosen the check.
- `Remaining` can rise within a window until agent rate limits share one Redis counter. Make `remainingIncreases` fail once they do.
- An opaque `htk_` key names no user before sign-in, so direct REST calls with one get the headers only at Everyone.
- Three samples show the shape of a response, not a latency baseline.
- `clientMs` includes the network from this machine. Compare `total` between runs instead.
