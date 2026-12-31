# Task writer and chip evaluation

## Sub-features

- `short-task-writer-rollout` Short task-writer rollout.
- `writer-board-format` Task Writer keeps the board's recurring section order and title pattern, keeps each section short, and fills only that board's custom fields. A Ctrl+J save checks those values against the board before it writes them (`htpr-7471-writer-board-format` retired in HTPR-10260; always on).
- `writer-old-structure` Task Writer keeps the board's full section list, a source-grounded Control, and ICE scores that each have a short reason, while still aiming for about 180 to 240 visible words (`htpr-7500-writer-old-structure` retired; always on).
- `plain-language-ticket-template` A move into the Valentin Review column on board 15 or board 4060 needs the five labels in `docs/ticket-template.md` in the description or the newest agent comment. Agent ticket creates and updates no longer need those labels (HTPR-10148); only the column move still reads them.
- `task-create-ai-step-timing` A Ctrl+J New Task save records how long the writer step took, and the New Task window records how long the title step took, beside the save and screen-update times. The saved ticket and the screen stay the same (`htpr-8095-task-create-ai-step-timing` retired; always on).
- `writing-house-rules` Agent comment and question text is still checked for a dashed code name, a plain quote of Valentin, a Question in the wrong shape, or a sentence over twelve words. Agent ticket creates and task updates are no longer refused for ticket parts or any writing rule (HTPR-10148). A human write is not checked. `htpr-8798-writing-house-rules` retired; always on.
- `shared-ticket-writing` Retired on create (HTPR-10148). An agent that saves a new ticket through the app create route is no longer writing-checked; only agent comments and questions still are.
- `writer-urgency` Task Writer sets priority to Urgent when the note has an urgency word and the three words before it do not negate it (`htpr-9009-writer-urgency` retired; always on).
- `task-writer-brain-tag` The writer can always set project labels (`htpr-7513-writer-project-labels` retired in HTPR-10260; always on). When the board already has brain labels, Task Writer picks exactly one. The user does not name the tag (`htpr-9010-task-writer-brain-tag` retired; always on).
- `task-writer-memory` Accepting a Task Writer draft on the New Task window or in the ticket's AI writer records the raw note, capped at 2,000 characters, and the save posts which of those fields changed. The screen does not change (`htpr-9010-task-writer-memory` retired; always on).
- `jev-duplicate-hint` Task Writer asks Jev whether each similar ticket is the same work. When Jev is at least 0.9 sure, the first sentence of the description is "Looks like TICKET may cover the same work." Every other draft adds no sentence and spends nothing on Jev (`htpr-9046-jev-duplicate-hint` retired in HTPR-10285; always on).
- `forgiving-compose-create` A create with `compose: true` needs no title and no description. `POST /api/mcp/tasks/create` writes the title, the description, the priority, the size and the labels from the rough note with Task Writer and board search, in one call. When the writer is turned off, slow, over its allowance or empty, the ticket is still saved with the caller's own words, a clean title taken from the first line of the note, and `composed: false` plus a short `compose_fallback_reason`. Without `compose`, create still requires a title. With or without it, a field create does not know, such as `prioritty`, gets a 400 that names it and suggests the closest one, and the column can be sent as `section_id` or `sectionId`. See `src/lib/mcp/tasks/composeCreate.ts`, `src/lib/mcp/tasks/validators.ts`, `src/lib/mcp/tasks/types.ts` and `src/lib/mcp/operations/tasks/create/operation.ts`.

## How to get to it (user POV)

GitHub Actions: Task writer live eval. No app UI changes.
Sources: `scripts/task-writer-eval.cjs`, `.github/workflows/task-writer-eval.yml`.

The one screen worth opening is the board at `/project?id={id}`, and the visible thing to check there is the shortcut bar entry `Add task` (source: `src/lib/constants/shortcuts.ts`), which every board shows on load. The board rewrites its own URL after load to add `surface`, and `view` when a view is applied, so a check must never assert the bare `/project?id={id}` path; assert visible text instead. Ctrl+J (Cmd+J on a Mac) opens the writer window, and `New Task` appears only after that key press, so a check without the key press must not expect `New Task`. The writer window opens without a model call, because the draft is only requested once a note is sent. On phone the rail shows only the plus icon, so reach the window with the key press instead of a rail label. The writer draft, priority, and duplicate sentence show on the saved ticket. The New Task window and the AI writer on a ticket are the screens that record a writer note for board memory. Timing shows up on the `app_task_create_latency` event as `ai_task_writer_ms` and `ai_title_ms`, not as new copy on the ticket.

Agent ticket creates and task updates are not writing-checked (HTPR-10148). Agent comments and questions still are. The agent create tool writes through `src/lib/mcp/operations/tasks/create/operation.ts` and `src/lib/mcp/tasks/services.ts`; the app create route through `src/lib/api/task-writes/create-global.ts`, `src/utils/controllers/tasks/create.ts` and `src/utils/controllers/tasks/createTaskCore.ts`; the agent update through `src/lib/mcp/tasks/updateTask.ts` and `src/utils/controllers/tasks/single.ts`, which saves only the fields listed in `src/utils/controllers/tasks/singleTaskFieldHelpers.ts` for people and agents alike (a `dry_run` update stops at `src/lib/mcp/tasks/fields/preview.ts` and saves nothing); a description edit through `src/utils/controllers/description/common-description-create.ts`; a draft publish through `src/lib/mcp/operations/drafts/[draft_id]/publish/operation.ts`. Boards 15 and 4060 are the internal boards for the plain-language move gate. The Valentin Review column is a section on those boards, not a separate page.

To verify agent ticket creation directly via API, use only one action: send `POST /api/mcp/tasks/create` with action-level `auth: "agent"`, body `{"project_id": "{id}", "title": "...", "description": "..."}` (note snake_case `project_id`, never `projectId`, and no `agentId` or `auth` inside `body`), and expect HTTP `200` with `"Task created successfully"`. Messy titles and descriptions containing backticks, code identifiers, long sentences, and no template headings must succeed. Do not add a second API call to the browser-session route `/api/tasks/createGlobally`.

To verify the forgiving one-step create directly via API, use only one action: send `POST /api/mcp/tasks/create` with action-level `auth: "agent"`, body `{"project_id": "{id}", "compose": true, "prompt": "rough note about a broken pdf link on pricing page"}` with no `title` at all, and expect HTTP `200` with `"Task created successfully"`. A preview without AI keys answers `"composed": false` with a `"compose_fallback_reason"`, and the ticket must still be saved with the rough note as its description and `Rough note about a broken pdf link on pricing page` as its title. A deployment with a working writer answers `"composed": true` with the writer's title, description, priority, size and labels. Both answers are a pass. A 400 naming `title`, or any status other than 200, is a fail.

## Driving it with agent-browser

1. Confirm the merge's Production deployment succeeded.
2. Dispatch Task writer live eval on `production` (Actions > Task writer live eval > Run workflow), or read the newest scheduled run. The scheduled run on production is the same replay, without spending a dispatch.
3. Require QA identity 985 and all 22 cases.
4. Read score and cleanup artifacts, not only the job badge.
5. Replay the committed baseline with `node scripts/task-writer-eval.cjs` (no flag; the no-argument path compares against the committed baseline and prints the diff). `--verify-baseline` is not a flag the script reads and is silently ignored.

Board format, old structure, urgency, brain tag, and the duplicate sentence:

6. Open a board you can write on and press Ctrl+J.
7. Send a short note and open the saved ticket.
8. For board format, use a board whose tickets share a title pattern and custom fields. The new ticket keeps that order. A custom field value that is not on the board is dropped. See `src/app/api/ai/_lib/taskWriterRun.ts`.
9. For old structure, confirm the draft still has the board's sections. When the board uses ICE, each of Impact, Confidence, and Ease has a 1 to 10 score, a short reason, and a total out of 30.
10. For urgency, put "urgent" in the note with no negating word in the three words before it. Priority becomes Urgent (index 1). "not urgent" does not. The words are urgent, asap, today, right now, immediately, blocker, and production down, plus the same ideas in German, French, Spanish, Dutch, Portuguese, and Italian. See `src/lib/ai/taskWriterUrgency.ts`.
11. For the brain tag, the board must already have at least one of brain-light, brain-medium, brain-hard, or brain-extra-hard, and project labels from the writer must be allowed. The ticket gets exactly one. If the model picks none, the save keeps brain-medium when that label exists. See `src/lib/ai/taskWriterBrainLabels.ts`.
12. For the duplicate sentence, the board needs a similar open ticket and a team key that is not a customer's own key, unless the team is an internal comp team. When Jev's confidence is 0.9 or higher, the first sentence uses that ticket's number. Otherwise there is no warning. See `src/lib/ai/jevDuplicateHint.ts`.

Plain language and house writing rules:

13. As an agent, create a ticket on board 15 or 4060 without opening on "What's wrong or wanted:". POST /api/mcp/tasks/create returns 200 and saves the ticket. The same create on a client board such as 339 succeeds too.
14. Move that ticket to Valentin Review. The move is still refused when neither the description nor the newest agent comment has the five-label block. See `src/lib/tickets/plainLanguageTicket.ts`.
15. As an agent, create a ticket whose description has no Problem, Fix, Done when, Risk, or Decision line, long sentences, backticks, file paths and `snake_case`. The create returns 200. A dashed code name, a line that quotes Valentin in quote marks, and a Question in the wrong shape are still refused on agent comments, not on ticket creates or updates. See `src/lib/agents/writing.ts`.
16. As an agent, save a new ticket with POST /api/tasks/createGlobally using the same messy text. It returns 200. A human save is allowed either way.

Timing and board memory:

17. Save a Ctrl+J New Task. On `app_task_create_latency`, `ai_task_writer_ms` is set when the writer step ran. On the New Task window, `ai_title_ms` is set when a title was generated. Off leaves the measurement that did not run null. See `src/lib/analytics/productPerformance.ts`.
18. On the New Task window, accept a Task Writer draft that changes the title or priority, then save. The browser POSTs `task_writer_field_diff` to POST /api/ai/project/memory. The client caps the note at 2,000 characters (`src/lib/ai/boardMemoryClient.ts:6,138`); the route itself accepts up to 20,000 (`src/app/api/ai/project/memory/route.ts:63`). Changed fields are title, priority, size, labels, status, due date, and start date. If board memory is off, the response has enabled false and an empty learned list. A note with an email, a phone number, a street address, or a secret is not learned. Off does not post.

Read-only live evidence, 2026-11-20: scheduled run
[44531722737](https://github.com/hypertask-ai/hypertask/actions/runs/44531722737) on
production sha `503253315064cb65e98791327cf3415a448827ea` succeeded, its
`task-writer-live` job ran both `tests/task-writer-eval.test.cjs` and "Replay live
writer and chips as QA 985", and artifact `task-writer-live-scores` held
`live.json.status.json` with `{"completed":22,"pendingTaskIds":[]}`. A fresh
dispatch needs the repo's QA login secrets and a model key; without them the UI
half below is the reachable drive and the eval is
`verified-unreachable: Actions secrets QA_LOGIN_EMAIL/QA_LOGIN_PASSWORD and a model key; tried
reading the newest production run and its score artifact (done)`.

Ctrl+J on a board you can write on (board 7049 as QA 985) opens the New Task
window; `ht-verify press "Control+j"` then `ht-verify probe body --text`. The
empty window shows the writer box and the draft is not requested until you send
a note, so do not send one just to prove the window opens. The writer flags read
EVERYONE live (`ht-verify flags show <key>`), so flag-off proofs are the named tests.

## Gotchas

- Raw writer markers are saved instead of parsed descriptions.
- A chip requests a section already present.
- Empty chip fallbacks masquerade as model success.
- Missing cases, transport errors or cleanup failures appear green.
- QA credentials reach candidate code or artifact uploads.
- A flag lookup failure still applies house writing rules and shared ticket writing.
- Board format loads at most 50 custom fields, ordered by ranking.
- The Ctrl+J due date is set with no flag: `htpr-7054-ctrlj-due-date` retired in HTPR-10260 and is always on, so there is no flag-off proof for it.
- Jev adds no sentence when search fails, the team has no key, the team pays with its own key and is not an internal comp team, or confidence is under 0.9.
- Urgency ignores a match when a negating word such as not, no, or never sits in the three words before it.
- The brain tag does nothing on a board with no brain labels, and it does not run when the writer cannot set project labels.
- Board memory posts only when a recorded field changed. An unchanged draft sends nothing. The Ctrl+J compose writer does not send this signal. The New Task window and the ticket AI writer do.
- Plain-language refusal applies only on boards 15 and 4060.
- Step timing does not change the saved ticket, its copy, or the save order.

### What proof to collect

Save the successful production workflow run, its exact head SHA, scores and
pending-ID report. Known baseline violations are measured debt, not healthy text.
The long non-A/B control must fail; finished synthetic A/B controls must pass.
Synthetic cases contain no customer text. Historical pair provenance follows
https://app.hypertask.ai/detail/project-15/7976#comment-314535.

### Short task-writer rollout

Short task-writer style is permanent (`htpr-7977-short-task-writer` retired; always on).
Ordinary drafts stay under 240 visible words and skip experiment headings.
A/B sections appear only when the ticket is an A/B test and board instructions
or a matching template request that layout.

### Board label pilot (Jev)

Offline: no app change, no flag. `scripts/task-writer-label-eval.cjs` compares Jev's
one-question-per-label picks with today's writer label decision on 200 past board 15
tickets. Re-run with a capped OpenRouter key and an Anthropic key, or check the committed
numbers with `--check-baseline`. First run, 2026-11-10: Jev loses on right labels and
wins on wrong ones only when asked about labels a writer sets, so it replaces nothing.
See `tests/fixtures/task-writer-label-eval/report.md` and HTPR-9047.

### Cleanup

Only run-created QA Sandbox 7049 tickets are soft-deleted and read back.
A failed cleanup leaves IDs in the status artifact for recovery.

### Brain tag eval (HTPR-9044)

`scripts/brain-tag-eval.cjs` compares Jev against Haiku on 200 board 15 tickets
that already carry a brain label, and scores exact match, the confident subset,
latency and cost. It is offline: no workflow, no app behaviour, no production
data written. `node scripts/brain-tag-eval.cjs --replay=<scores.json>` rebuilds
the report from a saved run. Method and the first result are in
[docs/brain-tag-eval.md](../../../../../docs/brain-tag-eval.md).
