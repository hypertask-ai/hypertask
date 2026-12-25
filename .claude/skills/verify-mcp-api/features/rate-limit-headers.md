# Rate limit headers

## Sub-features
- REST 200 responses may carry `RateLimit-*` or `X-RateLimit-*` headers.
- `Server-Timing` breaks the server time into phases such as `auth`, `auth_db`, `ratelimit`, `handler` and `total`.

## How to get to it (user POV)
An agent reads these headers to slow down before it gets a 429.

## Driving it with ht-verify-api
`ht-verify-api drive rate-limit-headers --base-url <url> --out .evidence/HTPR-N` sends three sequential `GET`s to each of `/api/mcp/projects`, `/api/mcp/tasks?limit=5` and `/api/mcp/tasks/mine?limit=5`.

| Field | Meaning |
|---|---|
| `rateLimitHeaders` | the exact headers on each sample; `{}` means none were sent |
| `rateLimitHeadersPresent` | true only when every sample carried at least one |
| `serverTiming` | phase durations in ms for each sample |
| `medianMs` | median per phase, plus `client` for the full round trip |

## Gotchas
- `ok` means every sample answered 200. It does not mean rate-limit headers exist.
- Three samples show the shape of a response, not a latency baseline.
- `client` includes the network from this machine. Compare `total` between runs instead.
