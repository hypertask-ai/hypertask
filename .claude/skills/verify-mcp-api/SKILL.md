---
name: verify-mcp-api
description: Prove Hypertask's agent surfaces by driving them over HTTP with your own agent token. Covers the REST API under /api/mcp/*, MCP JSON-RPC on /mcp, OAuth discovery at /.well-known/oauth-protected-resource, and Code Mode (hypertask_code_search, hypertask_code_execute). Use before the PR and after deploy for any ticket touching those routes or tools.
---

# Verify the Hypertask API and MCP server

Browser UI proof stays with [verify-hypertask](../verify-hypertask/SKILL.md). This skill
covers what an agent or MCP client touches. Never use Valentin's login, cookies or
storage state. Never print, paste or save a token. Every authenticated call uses
`HYPERTASKS_JWT_TOKEN`, your own agent token, and the helper redacts it from stdout
and evidence.

Prior art: checked verify-hypertask, hypertask, ship and maintain-verification-skill. None fits, because none drives `/api/mcp/*` or `/mcp` over HTTP and saves proof.

## Launch

Pick one target per run.

- **Production after deploy:** `--base-url https://app.hypertask.ai`. Nothing to start.
- **Local before the PR:** `.claude/skills/verify-hypertask/bin/ht-verify up && .claude/skills/verify-hypertask/bin/ht-verify seed`,
  then `--base-url http://127.0.0.1:3000`. It is ready when `/login` answers 200. A seeded
  local database has its own secrets, so a production token gets 401 there. Without a
  local agent token, a local run proves only the public doctor checks and `auth-oauth`.

Load your own identity once per shell:

```bash
IFS=$'\t' read -r _ token_file < <(.claude/skills/ship/scripts/ship-identity)
export HYPERTASKS_JWT_TOKEN="$(cat "$token_file")"
```

## Doctor

```bash
.claude/skills/verify-mcp-api/bin/ht-verify-api doctor --base-url https://app.hypertask.ai --out .evidence/HTPR-N
```

The doctor is read-only. Unauthenticated `GET /api/mcp/projects` must return 401, and
`/.well-known/oauth-protected-resource` must return 200 JSON. With a token set, it also checks
`GET /api/mcp/projects` 200 and `POST /mcp` `initialize` with a supported protocol
version (`2026-07-28`, `2025-11-25`, `2025-03-26`). Without a token, those checks show
`skipped`. Run the doctor first, and again whenever a drive looks wrong.

## Drive

```bash
.claude/skills/verify-mcp-api/bin/ht-verify-api drive <area> --base-url <url> --out .evidence/HTPR-N
```

| Area | What it proves |
|---|---|
| `rest-tasks-boards` | projects, tasks and my tasks answer 200 with their arrays; `Server-Timing` carries `total` (and `auth_db` when a lookup ran); page 1 and page 2 of a cursor share no ids; 400, 401, 403 and 404 leak no stack trace or token |
| `mcp-tools` | byte size and estimated tokens of `tools/list` on `/mcp`, `?tools=meta` and `?mode=code`; what the server negotiates for `2025-03-26`, `2025-06-18` and `2026-07-28`; schemas, annotations and error redaction |
| `auth-oauth` | resource metadata names `resource` and `authorization_servers`; `/mcp` without a token gets 401 with a `Bearer` `WWW-Authenticate` carrying `resource_metadata=` |
| `code-mode` | the lean list is exactly two tools under 4,096 bytes; 30 everyday phrases find the right tool in the top 3 at least 95% of the time; every search stays under 8,192 bytes; execute reads across two calls, stays sandboxed, stops at 25 calls and reports errors |
| `rate-limit-headers` | what `RateLimit-*`, `X-RateLimit-*`, `Retry-After` and `Server-Timing` say on three samples of three routes. It observes: missing headers are reported, not failed |
| `write-idempotency` | **Writes.** Creates one tagged task and one comment, replays both with the same `Idempotency-Key`, reads the task back over REST and MCP, then trashes it |

Each feature file under [features/](features/README.md) lists the sub-features, evidence
fields and gotchas. Every drive except `write-idempotency` only reads.

### The write drive

```bash
.claude/skills/verify-mcp-api/bin/ht-verify-api drive write-idempotency --project <sandbox-project-id> --base-url <url> --out .evidence/HTPR-N
```

`--project` is required. Without it the helper exits 2 before sending anything. Use your
own test board, never a customer board. Cleanup runs in a `finally` block, and
`cleanup trashed every probe task` lists any `leftovers` to trash by hand.

### A red drive can be the right answer

A claimed protocol is not proof. If `initialize` returns `2026-07-28` but
the server's discover method answers `Method not found`, `mcp-tools` fails. Report that as a product
gap. Never loosen a check to make a drive pass.

## Evidence

The helper prints one JSON object: `{ command, ok, target, data, evidence, error }`.
Exit 0 means every check passed, 1 means a check failed, and 2 means a usage error or
a missing token. It saves `<out>/<area>.json` (or `doctor.json`) on both pass and fail.
The file holds status codes, timings, byte sizes, counts, tool names, probe ids and the
headers `content-type`, `server-timing`, `www-authenticate`, `mcp-protocol-version`,
`retry-after` and any rate-limit header, never response bodies. Keep proof under `.evidence/<ticket>/` and quote the
`ok` line and the file path in the ticket. Never commit `.evidence/`.

Proof standards: drive the real routes a client calls, not test-only endpoints. A
200 is not success on `/mcp`. The helper fails on a JSON-RPC `error` or a tool
`isError`. A fixture run or a preview is not live proof.

## Cleanup

The helper starts no processes. `write-idempotency` trashes its own probes; if the process
is killed mid-run, trash the task titled `[VERIFY-API-PROBE] ...` by hand. A local stack goes down with
`.claude/skills/verify-hypertask/bin/ht-verify down`. Delete only the board rows you
created. Cleanup never deletes `.evidence/<ticket>/`. The proof outlives the run.

## Helpers

- `.claude/skills/verify-mcp-api/bin/ht-verify-api`: Node 24 with no dependencies. Run `doctor` and `drive` as shown above.
- `.claude/skills/verify-mcp-api/data/search-battery.json`: the 30 phrases, the tools that count as a hit, and the broad queries checked for size only.
- `node --test tests/verify-mcp-api-skill.test.cjs` checks the skill against a loopback fixture.
