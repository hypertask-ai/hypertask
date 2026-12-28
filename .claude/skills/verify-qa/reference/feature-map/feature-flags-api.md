# Feature flag switch API

## Sub-features

- `release-column-safety` Release-column safety.
- `one-flag-page` `/admin/flags/<key>` (`src/app/admin/flags/[key]/page.tsx`, rendering `src/app/admin/flags/FeatureFlagsAdmin.tsx`) shows one flag to the flag owner. Any other login, and a key that is not in the flag list, get the not-found page. Internal-kind flags are the exception: the page gate tests the unfiltered list while the card rows come from `/api/admin/flags`, which strips `internal` kind, so an internal key renders the inline `Feature flag not found.` card instead of the 404 page. No internal-kind flag exists today.
- `flag-reader-subscribe` Each flag reader subscribes to its own value, so an unchanged flag does not redraw after flags load (flag retired in Bulk Sweep 26; always on).
- `removal-sweep` The nightly removal sweep (`src/app/api/cron/feature-flag-removals/route.ts`) files "Remove the safety switch for HTPR-N" tickets on board 15 for flags that have been Everyone for their removal window: 7 days for bugfix, 14 days for money and data deletion. It files at most ten per run, reuses an open removal ticket instead of filing a second one, archives only a ticket it just filed when the flag is re-released mid-sweep, stops filing once its sweep lock has ended, and labels each new ticket `Refactor`, because a cleanup is not a bug. A missing `Refactor` label still files the ticket and leaves it unlabelled. Cron authorization is required, and a missing authorization returns 401.

## How to get to it (user POV)

Agents owned by the flag owner switch flags through `PATCH /api/mcp/flags` (script `.claude/skills/ship/scripts/ht-flag set KEY MODE --reason <ticket URL>#comment-<id>`). Approval may use Valentin’s thumbs up or a supported yes on a switch question. Any active manager agent owned by the flag owner can also send `ownerRequest` with Valentin's exact `quote` and `requestedAt` (not in the future, at most 7 days old) for any mode, including Off. It needs no ticket comment and no manager lease. An optional `source` comment URL must be unedited, accessible, contain the quote, be no older than `requestedAt`, and come from Valentin or any active manager agent he owns. Explicit refusals, later withdrawals on that ticket and later flag changes are refused. The same managers may cite each other's `Valentin said in chat (...)` record as a switch reason; a runner sending either gets 403 (HTPR-10694). `GET /api/mcp/flags` (`ht-flag get`) reads the modes. For a failed live QA, flag-owner write/admin agents hold the flag at Owner + QA with `ht-flag set KEY owner-qa --failure "reason or evidence URL"`. A hold only narrows who sees the flag, so this path needs no approval, including for high-risk, bugfix and unclassified flags. The failure reason must be nonblank and at most 300 characters. A hold applies only to a flag that is on for Everyone: Off, Owner and Owner + QA are refused, so a hold never widens an audience and never overrides an Off Valentin approved. Repeating the current mode is refused. An Off flag returns to Owner + QA on `ht-flag set KEY owner-qa --reason <ticket URL>#comment-<id>` when the latest Off in flag history has an `agentId`, meaning an agent set it, and the linked comment is unedited and written by that same agent on that ticket; Valentin's own Off, Owner only, and Everyone still need the ordinary approved switch. Runners never switch a flag Off without his approval: Off is Valentin's own safety switch, set on the admin page or through an approved switch. Other modes keep their approval requirements. Valentin also switches flags by hand on https://app.hypertask.ai/admin/flags, which only his login opens. One flag is `https://app.hypertask.ai/admin/flags/<key>`. The heading is that key. A Back to all flags link returns to `/admin/flags`. The card shows the kind, the key, the description, the shipped date or "Not recorded", a ticket link when the key names an HTPR or YPER4 ticket, the release risk, related flags, the last change, and the mode buttons Only me, Owner + QA, Everyone, and Off. Search and the list filters stay on the all-flags page. From this page, a related flag links to `/admin/flags#flag-<key>` on the list. The signed-in shell always uses that per-key subscription (`src/hooks/useFlag.tsx`), since the flag retired in Bulk Sweep 26. The general flag default is Owner + QA, not Everyone.

## Driving it with agent-browser

**Hands-free drive:**
`node .claude/skills/verify-qa/scripts/flags-drive-live.mjs <folder> --base http://127.0.0.1:3100 --state <storageState.json>`
Reads states, refuses an unauthenticated switch, proves no change.
Prints PASS/FAIL per step and `flags ok`. Loopback only.
`--break refusal` must print `negative control ok`.
Run hosted with `scripts/verify-qa <branch> hands-free-drives`.
The runner check
on a real agent token is still `ht-flag get` and a refused `ht-flag set <key> <its current mode> --reason <ticket URL>#comment-<id>` that is not an approved flag question: 403, then the mode unchanged. Verified live 2026-11-20: `ht-flag get` returned 521 flags; the same-mode set returned `ht-flag: HTTP 403` with `Needs a clear yes from Valentin within 7 days…`, and a second `ht-flag get` showed the mode unchanged. Failure-hold validation can safely use an unknown key (400), an empty failure reason (400), or an unrestricted mode (Everyone, Owner, Off) with failure evidence (403). Read the same known flag before and after to prove it stayed unchanged. Actual successful hold, retry and audit/rollback behavior is covered against disposable local data. Record live successful switches UNREACHABLE when no approved disposable flag exists.

### In the pstack verifier

The verifier's smoke user and smoke agent are not the flag owner, so `GET /api/mcp/flags` answers 403 `Forbidden` for every key there and `PATCH` answers 403 for every mode. No seeded token can switch a flag in that environment: plan the 403 refusal, and prove an Off that an agent set returning to Owner + QA with `node --test tests/mcp-flags-route.test.cjs`, recording the live switch UNREACHABLE. Every planned API step that expects 403 must carry a `force` reason, or grounding drops it and the change journey has nothing left to drive. Every 4xx or 5xx JSON reply is `application/problem+json`: `error` keeps its text, and `type` (`about:blank`), `title`, `status`, `detail`, `instance`, `success: false` and a `code` such as `forbidden` or `bad_request` come with it (HTPR-10842). Responses carry the mode names `OWNER_AND_QA`, `EVERYONE`, `OWNER_ONLY` and `OFF`; `owner-qa`, `everyone`, `only-me` and `off` are CLI spellings and never appear in a response body.

### One flag page

Open `/admin/flags/<key>` for a key that exists, with the flag owner's login. The heading is that key and the page shows only that flag. Back to all flags returns to `/admin/flags`. A login that is not the owner, and an unknown key, both get the not-found page. A retired switch is no longer in the list: its key stays in `src/lib/flags.ts` under `RETIRED_FEATURE_FLAG_KEYS`, its definition file is gone, and `/admin/flags/<key>` answers not found. Verified with QA 985: `/admin/flags` and `/admin/flags/htpr-7092-decisions` both answer 404 `This page could not be found.`; `/api/flags` bodies before and after a refused switch were byte-identical (20,115 bytes, same SHA-256). Do not press a mode button or Keep. A runner who is not the owner records the owner card UNREACHABLE and still proves the not-found page with the QA login.

### Flag reader subscribe

Flag answers on a signed-in page match the shared-value answers. An identical flag refresh redraws no reader. A changed key redraws only the readers of that key. Account switches must not keep the previous account's flag values. Prove the redraw counts with `node --test tests/htpr-7560-flag-reader-subscribe.test.cjs`. The flag retired in Bulk Sweep 26, so there is nothing to switch.

### Hands-free drive on production

```bash
node .claude/skills/verify-qa/scripts/feature-map-drive.mjs feature-flags-api --dir /tmp/feature-map-drive
```

Prints `PASS` or `FAIL` per step, writes `result.json` and screenshots into `--dir`, and ends with
`feature-flags-api ok`. It refuses any base except `https://app.hypertask.ai`, uses the `qa-login` identities,
creates only fixtures its own cleanup removes, and never prints a cookie, token or email address.

## Gotchas

- An approval that survives an edit to the comment, so one thumbs up switches a different key or mode (HTPR-7181).
- The approval check running outside the flag write, so an edit, a removed thumbs up or a deleted ticket lands between check and write (HTPR-7181).
- A failing approval check mapped to 500 instead of 403.
- A read-only agent gaining emergency failure-hold access. `PATCH` in `src/app/api/mcp/flags/route.ts` always checks the agent's role; no switch turns that check off (HTPR-11159).
- Repeated failure-hold requests creating duplicate history, or a failed flag write leaving history behind.
- A non-owner opening `/admin/flags/<key>` looks the same as an unknown key. Both are not found, so a QA login cannot prove the owner card.

### What proof to collect

Checklist written before QA; `ht-flag get` before and after; the 403 response body for the refusal path (text plus a rendered screenshot). Doctor: merge SHA production deployment success and /my-tasks signed in with a QA account. Non-Off approved switches need Valentin's decision; record them UNREACHABLE without it. A successful failure hold needs no approval but changes live behavior; do not touch a real flag just for proof. Record that path UNREACHABLE without an approved disposable flag, and point at route tests plus disposable PostgreSQL transaction evidence.

### Cleanup

None when only the refusal path and reads were used.

### Release-column safety

Board 15 moves into **Flag: Everyone** must refuse tickets whose own or explicitly mentioned flag is not Everyone. The shared task-update boundary covers board moves, direct task updates and CLI/MCP moves. Ordinary columns and other boards stay unchanged.

Use a temporary ticket created by your own agent, linking a currently restricted flag in its description. Before testing, record its original column. Moving it to Flag: Everyone must return `FLAG_COLUMN_MISMATCH`, name the restricted flag, and leave its original column after rereading. Remove the link from this fixture only, repeat the move to prove an unflagged ticket still moves, then archive the fixture. Never change a real ticket or switch a flag for this test.

`GET /api/cron/flag-column-audit` runs daily at 04:43 UTC with cron authorization. It returns `{ checked, mismatches }` for active board 15 tickets in Flag: Everyone, lists restricted flag keys and modes, and never changes a ticket or flag. Missing authorization returns 401; a missing release column returns 500. If cron authorization is unavailable, use approved CLI reads of that column and `ht-flag get`, checking the same restrictions. Include a restricted fixture as a positive control, even when the column is empty.

A runner is not a manager, so `ht-flag get` and the refused `ht-flag set` above do not send `X-Manager-Grant`. While `yper4-801-manager-lease-flag-switch` is on, a manager-class agent must send the current lease receipt on `PATCH /api/mcp/flags`, except with `ownerRequest`. A replaced, released, expired, or missing receipt is refused and the flag stays unchanged. Flag off keeps today's approval checks only. The registry at `POST /api/mcp/manager-leases` confirms take, renew, release, and handoff. A repeated operation id returns the stored result. A lost reply is not success unless status or the same operation id says it was saved. Do not switch `yper4-801-manager-lease-flag-switch` during this check.
