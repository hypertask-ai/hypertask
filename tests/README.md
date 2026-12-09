# Local test fixtures

On the shared VPS, run only the tests for the files you changed
(`npm run test:file -- <files>`) and leave the full suite to CI. A local full
`npm test` and the premerge `next build` take one shared exclusive slot, so a
second one waits; every local heavy job runs at `nice -n 10` and the full suite
uses 2 test workers locally, 4 in CI (YPER4-339).

Docker-backed tests use the digest-pinned images in `.github/ci-images.json`:
`ghcr.io/hypertask-ai/ci-postgres:16-alpine` for PostgreSQL suites,
`ghcr.io/hypertask-ai/ci-postgres:16-bookworm` for agent-token backfill verifiers,
and `ghcr.io/hypertask-ai/ci-redis:7-alpine` for MCP transports.
CI authenticates with its read-only `GITHUB_TOKEN` before running these tests.

For local Docker pulls, use your own GitHub token with `read:packages` access
to the `hypertask-ai` CI packages. Never use another session's credentials:

```bash
printf '%s' "$GHCR_TOKEN" | docker login ghcr.io --username "$GITHUB_USER" --password-stdin
npm run test:file -- tests/mcp-transports.test.ts
npm run test:file -- tests/task-write-lock-postgres.test.cjs
```

If GHCR login is unavailable locally, a previously cached pinned image still
works. The transport test prefers an installed `redis-server`, so installing
that binary avoids Docker entirely. PostgreSQL suites and the backfill
verifiers honor `HTPR_PG_IMAGE` for an explicit locally available PostgreSQL 16
image (use the matching Alpine or Bookworm variant). A job with no registry
login, such as `repro-first`, leaves `HTPR_PG_IMAGE` unset and pulls the pinned
upstream `source` recorded in `.github/ci-images.json`, which is the image the
GHCR copy mirrors.

See [local premerge smoke](../e2e/smoke/README.md#local-docker-fixtures) for the
three-image setup used by `scripts/premerge-local.sh`.

The dependency-free `ci-image-sources.test.cjs` guard scans every file under
`tests/`, `e2e/`, `scripts/`, and `.github/`, plus root CI Compose files. Only
`.github/ci-images.json` upstream source fields are exempt because the mirror
must copy those sources; its consumers are not exempt. The existing root
`docker-compose.yml` is local-only PostgreSQL 14 and is not used by CI, so it
is left unchanged rather than silently upgrading a developer's data directory.

## HTPR-9617 chat verification

In the isolated preview, open `/chat` on desktop and phone. Fill the `Message`
textbox with `HTPR-9617 persisted question` and press Enter. On a fresh account,
this prepares the first native session but can leave the draft with
`AI chat is still loading. Please try again.` Capture the prepared session,
fill `Message` with the same text, and press Enter again. Check that the question
appears in the conversation, not just in the composer. With the signed-in browser cookies, GET
`/api/ai-chat/all-sessions` and expect HTTP 200 with that text in the response.
This checks saved history, not only the optimistic message display. The UI
supplies the chat-session ID and the required nested `message` request body;
a board ID cannot substitute for a session ID.

This browser check covers persistence through the changed transaction. The
lookup/insert race is deterministic in
`tests/htpr-9617-chat-order-postgres.test.cjs`: the real route runs against
Postgres while a reply insert is attempted between lookup and human insert.
CI must also keep the expected `QueuedStoredBeforeReply` violation in
`verification/formal/chat-send-queue/BugLookupRace.cfg` and pass the fixed model.

## Feature flag stubs

`tests/helpers/flags.ts` exports `stubFlags(overrides?)`. It builds `FEATURE_FLAG_DEFINITIONS`
from the real files in `src/lib/flags/definitions`, so adding or renaming a flag needs no test
edit. Override one field per real key, for example
`stubFlags({ "htpr-7582-agent-access-request": { defaultMode: "EVERYONE" } })`. An unknown key
throws instead of passing a stale test. ESLint fails any hand-made `FEATURE_FLAG_DEFINITIONS`
list and `vi.mock`/`jest.mock` calls for `@/lib/flags` in `tests/`.

CommonJS tests use `const { stubFlags } = require('./helpers/flags.cjs')` for
`isFeatureEnabled`, for example `stubFlags({ "htpr-8917-agent-waiting-person": true })`.
Values may be booleans or callbacks receiving the flag key and remaining call arguments.
The helper reads the same registry, rejects retired keys at setup and lookup, and rejects
any lookup absent from the map. Use `stubFlags({})` when no flag should be queried.

`node scripts/check-flag-stubs.mjs <base> <head>` rejects newly added literal unkeyed async
`isFeatureEnabled` stubs against the merge base. Existing unchanged stubs pass without a
baseline file. CI runs it in the `flag-stubs` lane of `ci-checks`; historical regression
fixtures and runtime-helper checks live in `htpr-10106-keyed-flag-stubs.test.cjs`.
