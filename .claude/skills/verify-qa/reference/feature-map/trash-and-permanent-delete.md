# Trash and permanent delete

## Sub-features

- `trash-and-permanent-delete` Trash and permanent delete.
- `trash-rows` The `/trash/<boardId>` rows, one per deleted task, and the permanent delete confirmation come from `src/components/PageComponents/Trash/ProjectContainer.tsx`.
- `archived-list` `/archived` (`src/app/archived/page.tsx`) is the Archive screen. G then E, or **Go to archived tasks**, opens it. The title is Archive. Tabs are Tasks Archive and Inbox Archive. Tab switches them. `/archived?inbox=true` opens Inbox Archive (G then R, or **Go to archived inbox**). Scopes are Active boards, All boards, and Archived boards. The first paint is active boards. Escape goes back.
- `archived-rows` Tasks Archive draws one row per archived task in `src/app/archived/ArchivedTasksComp.tsx`. Inbox Archive draws one row per archived notification in `src/app/archived/ArchivedInboxComp.tsx`. Restoring a row removes it from the list after the list refetches.
- `agent-archive-or-trash` An agent token can `POST /api/mcp/tasks/archive` or `POST /api/mcp/tasks/delete` with exactly one of `task_id`, `ticket_number`, or `project_id` plus `unique_index`. Archive sets status Archive. Delete calls the same Trash write as the app (`POST /api/queues/tasks/taskDeleteReminder`) and returns the task with `permanentlyDeleteAt`. This does not permanently delete.
- `agent-archive-done` With `htpr-8231-agent-archive-done` on, an agent write that sets a ticket in a Done column to Archive is allowed. Setting that ticket to Deleted still answers 403 `{ "message": "Authenticated agents cannot delete tasks in Done", "code": "agent_done_lifecycle_denied" }`. Flag off, Archive from a Done column is refused with that same 403. Default mode is Owner + QA.

## How to get to it (user POV)

From a board, press `G` then `E`, or run `Go to archived tasks`, to open `/archived`. Press `G` then `#`, or run `Go to trash`, to open
`https://app.hypertask.ai/trash/<boardId>` (`src/app/trash/[projectId]/page.tsx`)
with the heading `<board> - Trash`. `Go to trash` calls `redirectToTrash` in
`src/components/generalCommandActions.ts`, which pushes `/trash/<current board id>`.
`Go to archived tasks` pushes `/archived`. `/trash/<boardId>` is the only page that prints `Trash`; `/archived` never prints `Trash`. The Archive page prints `Tasks Archive` and `Inbox Archive`, and the scopes `Active boards`, `All boards`, and `Archived boards`. Its tab labels and scope labels are plain text with no button or tab role, so a saved check must not plan click actions on `Inbox Archive`, `Tasks Archive`, or a scope label. Open `/archived` and `/archived?inbox=true` directly and expect `Tasks Archive`, `Inbox Archive`, and `Active boards`, or press `Tab` to switch tabs. The role-bearing controls on Archive are the project picker button, whose accessible name includes a changing count, and the search field labelled `Search archived tasks…` or `Search archived inbox…`.

A task lands there when it is deleted: `#` on a board, Delete in the task card
menu, or the CLI. Deleting is a 30-day move, not a removal. Inside the trash,
`Shift+3` recovers the selected row and `Ctrl+Shift+3` permanently deletes it;
`#` on its own never removes a row for good. The recover tooltip still shows `#`.

## Driving it with agent-browser

Headless `agent-browser` against production, with the QA account 985 state file
`~/.config/hypertask-videos/storageState-qa.json`, on a board you own. Drive the
same calls the page drives, in this order.

1. Create one fixture task on the sandbox board and keep its id.
2. Trash it with `POST /api/queues/tasks/taskDeleteReminder` and body
   `{taskId}`. `src/pages/api/queues/tasks/taskDeleteReminder.ts` sets status
   `Deleted`, `deletedAt` now, `permanentlyDeleteAt` 30 days out (`30 Days from
   now`) and schedules the QStash job that hard-deletes it on that date.
3. Open `/trash/<boardId>`. `src/utils/controllers/trash/getByProjectId.ts`
   returns that board's tasks with status `Deleted`, newest `deletedAt` first.
   Each row carries id `trash-<index>`, so the first row is `#trash-0`, and
   shows creator, board ticket id, title and the permanent-delete date.
4. Keys, from `src/lib/contexts/Trash/handleKeyboardFunctions.ts`: `j` and `k`
   move the selection, `Escape` goes back to the board (`router.back()`),
   `Shift+3` recovers, and `Ctrl+Shift+3` permanently deletes. Both icon buttons
   are in the DOM on every row and only visible on the selected row, so assert
   visibility, not presence. `Trash2` and `RotateCcw` are icon component names, not
   accessible control names, so never plan a click action on `Trash2` or `RotateCcw`;
   use the keyboard bindings or the API routes instead. The permanent delete opens the `ConfirmDialog`
   `#confirmTaskDelete` with `Delete task` and `Cancel` (Enter and Escape); it is
   not a command list, and Escape closes it and leaves the row in place.
5. Recover with `POST /api/tasks/recoverTask` and body `{taskId}`
   (`src/lib/api/task-writes/recover.ts`): the row leaves the trash, the task is
   back on its board as `Normal`, and the scheduled delete job is cancelled.
   Recovering a task whose hard delete already started is refused.
6. Trash it again, then permanently delete with
   `DELETE /api/tasks/deleteTask?taskId=<id>` and expect 200 `Success`; the same
   call again answers 404. `src/utils/controllers/tasks/invokeTaskDelete.ts`
   deletes the whole same-board task tree with the parent, so trash a parent and
   a child together and confirm both are gone.

Open `/archived` and confirm the visible text `Tasks Archive`, `Inbox Archive`, `Active boards`, and a count; it must not show `Trash`. Open `/archived?inbox=true` and confirm `Inbox Archive` is already selected. Press Tab to switch tabs, not a click on the plain tab text. For the Trash assertion, open `/trash/<boardId>` and expect the heading text `Trash` and the board name there, never on `/archived`. Escape returns to the previous screen.

`POST /api/mcp/tasks/archive` for a fixture not in a Done column. Expect 200 and status Archive, then see that task on `/archived`. `POST /api/mcp/tasks/delete` for a second fixture not in a Done column. Expect 200 and a `permanentlyDeleteAt` about 30 days out, then see it on `/trash/<boardId>`. With `htpr-8231-agent-archive-done` off, archive of a fixture in a Done column answers 403 `Authenticated agents cannot delete tasks in Done`. Turn `htpr-8231-agent-archive-done` on and expect that archive to return 200, while delete of a Done-column fixture still answers 403.

Drive the refusals too, with ids you create for it. Permanent delete of a live
task answers 409 "Task is not in the trash". Permanent delete of a task you
cannot see answers 404 "Task not found or access denied". A task whose hard
delete is already claimed answers 409 "Task is being restored or permanently
deleted".

Row `#trash-0` is the newest deleted task, it carries the selection on load,
and only the selected row shows the two icon buttons: `Trash2` first, then
`RotateCcw`. The confirm dialog is `ConfirmDialog` `#confirmTaskDelete`.

Worked on production, 2026-11-20, QA 985, a disposable task on board 7049:

```bash
ht-verify api POST /api/queues/tasks/taskDeleteReminder --data '{"taskId":<task>}' --confirm --state "$QA_STATE"
# 200 {"id":<task>,"projectId":7049,"subTasks":[],"parentTask":null}
ht-verify open /trash/7049 --wait "#trash-0"
ht-verify probe "#trash-0" --text   # creator, QASA-<n>, title, "Sun, Dec 20, 10:46 AM"
ht-verify shot --session --out trash-row.png
ht-verify api DELETE "/api/tasks/deleteTask?taskId=<live-task>" --confirm --state "$QA_STATE"
# 409 {"message":"Task is not in the trash"}
ht-verify api POST /api/tasks/recoverTask --data '{"taskId":<task>}' --confirm --state "$QA_STATE"   # 200
ht-verify open /trash/7049        # the row is gone; the task is back on its board
ht-verify api POST /api/queues/tasks/taskDeleteReminder --data '{"taskId":<task>}' --confirm --state "$QA_STATE"
ht-verify api DELETE "/api/tasks/deleteTask?taskId=<task>" --confirm --state "$QA_STATE"   # 200 {"message":"Success"}
ht-verify api DELETE "/api/tasks/deleteTask?taskId=<task>" --confirm --state "$QA_STATE"   # 404 Task not found or access denied
ht-verify api DELETE "/api/tasks/deleteTask?taskId=999999999" --confirm --state "$QA_STATE"  # 404
ht-verify open /archived --wait body       # Tasks Archive / Inbox Archive, Active boards · All boards · Archived boards
ht-verify open "/archived?inbox=true"     # Inbox Archive selected, "All projects · <count>"
```

Agent routes (`/api/mcp/tasks/archive`, `/api/mcp/tasks/delete`) are
`verified-unreachable: agent bearer token; tried both routes without one and got
401`. `htpr-8231-agent-archive-done` reads OWNER_AND_QA and the delete of a
Done-column ticket stays 403.

### Hands-free drive on production

```bash
node .claude/skills/verify-qa/scripts/feature-map-drive.mjs trash-and-permanent-delete --dir /tmp/feature-map-drive
```

Prints `PASS` or `FAIL` per step, writes `result.json` and screenshots into `--dir`, and ends with
`trash-and-permanent-delete ok`. It refuses any base except `https://app.hypertask.ai`, uses the `qa-login` identities,
creates only fixtures its own cleanup removes, and never prints a cookie, token or email address.

`node .claude/skills/verify-qa/scripts/trash-and-permanent-delete-drive.mjs <folder> --base http://127.0.0.1:3100 --state <storageState.json>`
trashes its fixture, asserts the `/trash/<boardId>` heading and `#trash-0` row, and saves a screenshot.
It prints `trash-and-permanent-delete ok`; `--break heading` must print `negative control ok`. Loopback only.

## Gotchas

- Permanent delete on the trash page stays a human write. The agent archive and delete routes let an agent archive or move a ticket to Trash. It does not call `DELETE /api/tasks/deleteTask`. `htpr-8231-agent-archive-done` allows Archive out of a Done column and still refuses Deleted. Drive permanent delete as the QA human account.
- Permanent delete of a live task used to answer "Task not found or access
  denied", which read as a missing ticket instead of a refusal
  ([HTPR-8431](https://app.hypertask.ai/detail/project-15/8431)).
- A hard delete holds a claim for 30 minutes
  (`HARD_DELETE_PROCESSING_TIMEOUT_MINUTES`). A run that dies mid-delete leaves
  the task in the trash and retries answer 409 until the claim goes stale.
- A due task is also hard-deleted by the hourly sweep
  (`src/pages/api/queues/sweep.ts`), so "it never went away" and "it vanished
  early" are both possible and both need the `permanentlyDeleteAt` value.
- `src/pages/api/queues/sweep.ts` tags `sweep:lock` with an owner token so an expired sweep never deletes a newer sweep's lock, and rolls back `dueDateNotifiedAt` if overdue notification creation fails.
- The recover tooltip shows `#` while the binding that works is `Shift+3`.
- Legacy cross-board sub-tasks are detached instead of trashed with the parent
  ([HTPR-7187](https://app.hypertask.ai/detail/project-15/7187)).
- `htpr-10124-atomic-task-cleanup` (`OWNER_AND_QA`) moves permanent task tree
  cleanup into one transaction, so a mid-delete failure rolls back cleanly
  instead of leaving a trashed ticket stripped of comments or details.

### What proof to collect

Four screenshots, all on the same fixture: the board before deleting, the trash
row with its permanent-delete date, the board after recovering, and the trash
after the permanent delete with the task gone. For each write record the fixture
id, the board id, the account (985), the status and message returned, and the
`permanentlyDeleteAt` value read back from trash. Reload between steps; the page
reads the server, so a reload is the only honest check.

### Automated evidence

`node --test tests/feature-map-shape.test.cjs` holds this page to the five
headings and the `INDEX.md` link.
`node .claude/skills/maintain-verification-skill/scripts/feature-map-check.mjs`
re-checks that every path and route named above still exists.
`node --test tests/htpr-8431-trash-message.test.cjs` covers the 409 for a live
task, `node --test tests/task-hard-delete-auth.test.cjs` the hard-delete access
rules, and `node --test tests/htpr-7185-delete-task-undo.test.cjs` the board-side
delete and undo.

### Cleanup

Permanently delete the fixture, then reload the trash and confirm the row is
gone and no other task changed. If a delete claim is stuck, recover the task,
wait out the 30-minute claim and start again: never leave a fixture sitting in
the trash of a board that is not yours.
