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
| `rest-tasks-boards` | projects and `tasks?limit=5` answer 200 with arrays, `tasks/mine?limit=5` with `boards`; no token gets 401; seven bad query values on `tasks` and `projects` each get a 400 problem response; a bad time report date, a bad search `section_id` and a bad inbox `state` get 400; every `inbox/list` row matches `InboxItemSummary` in `/openapi.json`, and every `inbox/list?waiting_on=me` row matches `BlockerItemSummary`; a dry-run `tasks/update` on a missing ticket gets 404; a `tasks/move` with a quoted `task_id` gets 400; the search total does not change with `limit`, and a board 15 search by `section_id` returns only that column; `Server-Timing` carries `total`; two cursor pages share no ids |
| `mcp-tools` | `initialize`, then `tools/list` has at least one tool, and every `inputSchema.type` is `object`; the default list is at most 115,000 bytes; bytes and estimated tokens of the default, `?tools=meta` and `?mode=code` lists; a claimed `2026-07-28` also answers discovery; `hypertask_time report` refuses `date` and names `from` and `to`; no token gets 401 |
| `auth-oauth` | resource metadata names `resource` and `authorization_servers`; `/mcp` without a token gets 401 with a `Bearer` `WWW-Authenticate` carrying `resource_metadata=` and no `error=` |
| `code-mode` | both tools are listed for the caller; 30 everyday phrases find the right tool and action in the top 3 at least 95% of the time; negated phrases such as `undo delete` never offer delete or archive in the top 3; every search stays under 8,192 bytes; execute returns `{ "result": 2 }`, reads across two calls, stays sandboxed, stops at 25 calls, reports errors and stops a CPU loop within 2 seconds; the lean list is exactly three tools under 4,096 bytes |
| `rate-limit-headers` | three samples of three routes each carry integer `X-RateLimit-Limit`, `-Remaining` and `-Reset`; remaining never exceeds limit, and reset falls inside the next window; `remainingIncreases` and `Server-Timing` are reported |
| `write-idempotency` | two creates with one `Idempotency-Key` return the same task id, a changed body with that key gets 422 `idempotency_key_mismatch`, the board holds one task, and the temporary task is deleted and gone; `--board <id>` picks the sandbox, default 7049; boards 15 and 4060 are refused |

`.github/workflows/mcp-api-live-verify.yml` runs every area against production each night, one job per area, and every area except `write-idempotency` after each production deploy. `prod-health.yml` starts that run with `post_deploy=true` once its health job passes. Never start it earlier: the health job uses the same token, and a 429 there can roll production back. `write-idempotency` writes only to sandbox board 7049, so the workflow's agent must be a member of it.

Each feature file under [features/](features/README.md) lists the sub-features and gotchas.
Every drive except `write-idempotency` sends only reads, sandboxed read-only scripts, a dry run on a ticket that does not exist, or a move refused for its quoted ID on a ticket and board that do not exist.
`write-idempotency` creates one temporary ticket on a sandbox board and deletes it. To prove any
other write, use your own test board and record the created ids in the ticket. Never write to a customer board.

A red drive can be the right answer. If `initialize` returns `2026-07-28` but the server's
discover method answers `Method not found`, report a product gap. Never loosen a check to pass.

## Evidence

The helper prints one JSON object: `{ command, ok, target, data, evidence, error }`.
Exit 0 means every check passed, 1 means a check failed, and 2 means a usage error or
a missing token. It saves `<out>/<area>.json` (or `doctor.json`) on both pass and fail.
The file holds status codes, timings, byte sizes, counts, tool names and the headers
`content-type`, `server-timing`, `www-authenticate`, `mcp-protocol-version` and any rate-limit header, never
response bodies. Keep proof under `.evidence/<ticket>/` and quote the
`ok` line and the file path in the ticket. Never commit `.evidence/`.

Proof standards: drive the real routes a client calls, not test-only endpoints. A
200 is not success on `/mcp`. The helper fails on a JSON-RPC `error` or a tool
`isError`. A fixture run or a preview is not live proof.

## Cleanup

The helper starts no processes. A local stack goes down with
`.claude/skills/verify-hypertask/bin/ht-verify down`. Delete only the board rows you
created. Cleanup never deletes `.evidence/<ticket>/`. The proof outlives the run.

## Helpers

- `.claude/skills/verify-mcp-api/bin/ht-verify-api`: Node 24 with no dependencies. Run `doctor` and `drive` as shown above.
- `node --test tests/verify-mcp-api-skill.test.cjs` checks the skill against a loopback fixture.
