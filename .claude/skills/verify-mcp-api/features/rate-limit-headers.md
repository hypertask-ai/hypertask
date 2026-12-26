# Rate limit headers

## Sub-features
- REST 200 responses must carry `RateLimit-Limit` or `X-RateLimit-Limit`.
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
- The drive is red on production until the API sends a limit header on 200 responses. That is a product gap, so never loosen the check.
- Three samples show the shape of a response, not a latency baseline.
- `clientMs` includes the network from this machine. Compare `total` between runs instead.
