# Boards and views

## Sub-features

- `bulk-move-between-boards` Bulk move between boards.
- `first-agent-connection` First agent connection.
- `calendar-loading` Calendar loading.
- `bulk-selection-on-the-board` Bulk selection on the board.
- `column-limits-and-card-age` Column limits and card age.
- `board-hygiene-report` Board hygiene report.
- `mcp-duplicate-view-titles` MCP duplicate view titles.
- `mcp-board-list-sorting` MCP board-list sorting.
- `repeated-keyboard-archive-stays-in-its-column` Repeated keyboard archive stays in its column.
- `mcp-permanent-board-deletion` MCP permanent board deletion.
- `blocked-by-me` Blocked by me.
- `mcp-missing-view-labels` MCP missing view labels.
- `visible-archive-focus-order` Visible archive focus order.
- `agent-creator-filter` Agent creator filter.
- `empty-views-with-hidden-empty-columns` Empty views with hidden empty columns.
- `agent-status-chips` Agent status chips.
- `card-hover-layout` Card hover layout.
- `table-group-actions` Table grouping, tag checklist, hide and filter.
- `board-catch-all` Board URLs come from `src/app/[...boardURL]/page.tsx`. `/project` with an id opens the board. One segment `project-<id>` redirects to `/project?id=<id>`. Any other path is not found. No session cookie sends the visitor to `/login`. A user with no board sees the empty state.
- `board-settings-route` `/settings/board` redirects into board settings. The path may name board-general, board-ai, board-skills, board-files, board-members, or board-agents. Any other section, and a bare `/settings/board`, opens board general.
- `google-calendar-sync` With `htpr-3533-google-calendar` on, Settings, Calendar shows a Google Calendar card. Connect starts the link. Disconnect starts removal. Off hides the card and turns sync off.
- `ticket-prefix` With `htpr-6868-ticket-prefix` on, Create Board shows Ticket prefix, and Board, General lets an editor change it. A prefix is 2 to 5 letters or numbers and starts with a letter. The hint says tickets read like PREFIX-123 and old IDs keep working. A prefix already used on another board in the team is refused. Off hides both fields and the server refuses the write.
- `agent-pulse-dot` With `htpr-7339-agent-pulse-dot` on for Owner + QA, the agent chip on a board card and in the ticket header shows a 6px dot. It pulses while the agent is working and holds the waiting colour while the step is waiting for you. A stale status hides the chip. Off hides the dot. The chip text stays.
- `desktop-server-board` With `htpr-7406-desktop-server-board` on, a desktop first load draws the board when chat is open or pinned, and the chat column width is already reserved. Off skips that server board while chat is open.
- `github-per-board` With `htpr-7515-connect-github-per-board` on for Owner + QA, Commands lists Connect GitHub and Settings keeps the GitHub section. Off hides that command and sends the GitHub settings section back to MCP. Existing pull-request routing stays.
- `first-task-pointer` With `htpr-7549-first-task-pointer` on for the owner, a writable unfiltered seeded column that still has only the starter task shows Write your first task here. The button opens the compose palette. A real task, a filter, or a read-only board hides it. Off shows no pointer.
- `persist-size-once` With `htpr-7555-persist-size-once` on, unchanged saved query data is not measured again on every cache event. There is no screen. Off measures on every event. Same filters and the same byte limit.
- `board-shortcut-from-device` With `htpr-7588-board-shortcut-from-device` on, G then B (Go to task board) opens the board at once when that board is already in the list on the device, and refreshes the list in the background. Off waits for a fresh list on every press.
- `board-cards-first-draw` With `htpr-7644-board-cards-first-draw` on, a column whose card code is already loaded draws real cards on the first draw. Off draws the placeholder first.
- `board-card-data-once` With `htpr-7677-board-card-data-once` on, the board reads drafts and running timers once and shares them with every card. The choice is fixed when the board opens. Off lets each card read both lists itself.
- `calendar-control-state` With `htpr-7962-calendar-control-state` on for Owner + QA, the calendar Filter button is named Filter, off or Filter, N active, and Sort is named Sort, off or Sort, by the mode. Off uses Show filter options and Show sorting options. The active icon colour on this page stays the raw blue.
- `kanban-cleanup` With `htpr-8255-kanban-cleanup` on, cards and columns use a 4px radius, Graphite 2 scroll thumbs are square, desktop card avatars are 20px, and plain cards drop the extra hover shadow and the hidden left stroke. Off restores the previous classes. Column order and the other views stay.
- `section-not-filter` With `htpr-8536-section-not-filter` on, an agent task list or search accepts filter.section_not as column titles to leave out. Combining it with filter.section, section, or section_id returns a validation refusal. Off answers as before.
- `table-group-by-tag` With `htpr-8630-table-group-by-tag` on for Owner + QA, table view shows Group table. The menu lists Column and Tags. Tags groups rows by tag and saves that grouping on the view. Off keeps column grouping unless `htpr-8974-table-group-modes` is also on.
- `bulk-move-board` With `htpr-8737-bulk-move-board` on for Owner + QA, selected tickets can move to another board. The drive is under Bulk move between boards. Off hides the command and the bulk endpoint refuses.
- `bulk-archive-instant-hide` With `htpr-8928-bulk-archive-instant-hide` and `htpr-7137-bulk-archive-undo-all` both on, archiving more than one selected card clears the selection and hides those cards before the save finishes. Failed cards return selected and are named. One card stays on the existing archive path. Off waits on that path.
- `column-select-all` With `htpr-8929-column-select-all` and `htpr-7260-kanban-select-all` both on for Owner + QA, Shift+A selects every card in the focused column, else the hovered column, else the last focused card's column. Commands shows Select all in this column with Shift+A, and the shortcuts panel lists it under Board. A held key selects once. Off leaves only Ctrl/Cmd+A for the whole board.
- `board-github-repos` With `htpr-8951-board-github-repos` and `htpr-7515-connect-github-per-board` both on for Owner + QA, an agent can read and replace the board's GitHub repositories at `/api/mcp/projects/<projectId>/github`. Either flag off returns 404 not_found.
- `border-only-select` With `htpr-8960-border-only-select` on, board cards have no selection checkbox. Shift+click or X starts a selection. A click toggles a card while a selection exists. The selected card keeps the blue border. Off restores the checkbox.
- `selection-bar-button` With `htpr-8961-selection-bar-button` on for Owner + QA, Open actions on the board selection bar uses the neutral filled button. Off uses the indigo button. The label stays Open actions.
- `mouse-multiselect` With `htpr-8976-mouse-multiselect` on, Ctrl+click or Cmd+click on a card adds or removes it and does not open a new tab. Shift+click selects every card from the last clicked card to this one, in board order across columns. A click on empty board space clears the selection, and the selection bar shows one short hint the first time on desktop. Plain click opens the card, middle click opens a new tab, and Esc clears. Off restores today's clicks: Ctrl+click opens a new tab and Shift+click toggles one card in the same column.
- `calm-cards` With `htpr-8970-calm-cards` on for Owner + QA, cards use 4px corners and one avatar stack. Tags stop at two, and brain- and design-pass tags stay off the card. The In inbox pill is hidden. The agent status line on the tag row is hidden. Off restores the previous card, including up to three tags and the In inbox pill.
- `table-sort-columns` With `htpr-8973-table-sort-columns` on for Owner + QA, the table Sort button and a column header share one sort stack. The view stores the stack, and the account stores that view's columns. Off keeps the shared browser columns and the separate board sort button.
- `quick-tips-bar` With `htpr-9018-quick-tips` on for Owner + QA, the quick tips bar at the bottom of a board (`src/components/Global/BottomSettings_QuickTips.tsx`) shows six tips: Command center, Move (J K), Add task, Quick add, Archive, Search. Thin 1px rules sit between them, the keycaps use the command menu style, the bar has 4px corners, and an All shortcuts link at the end opens the shortcuts panel. Off keeps today's eight round dots and nine tips. The shortcut list itself lives in `src/components/Global/ConstantsQuickTips.ts`.
- `board-mobile-layout-stability` With `htpr-9829-board-mobile-layout-stability` on for Owner + QA, nothing jumps while a board loads. Loading cards in `src/components/PageComponents/Kanban/KanbanSectionComponents/section.tsx` take the real card height (76px plus the placeholder's metadata and subtask rows, no subtask rows when the board hides subtasks) instead of 100px, and the column count uses tabular digits. The view tabs in `src/components/PageComponents/Kanban/HeaderComponents/ViewTabsBar.tsx` stay on one row that scrolls sideways with arrow buttons instead of wrapping when views and tags arrive. Phone buttons and `/search` are in [mobile.md](mobile.md) and [search.md](search.md). Off restores the old heights and wrapping tabs.
- `hide-left-sidebar` With `htpr-9686-hide-left-sidebar` on for Owner + QA, Ctrl+K lists Hide left sidebar (Show left sidebar while hidden) in App shell surfaces, and Ctrl+\ (Cmd+\ on Mac) does the same on desktop. Hidden removes the left rail (`src/components/PageComponents/Kanban/HeaderComponents/AppShellRail.tsx`), sets `--app-shell-rail-w` to 0px so pages use the full width, and leaves a small arrow tab in the middle of the left edge that shows the rail again. The palette entry lives in `src/components/Modals/commands/HTC/commands.tsx`. The choice is saved per person as `UserSetting.leftSidebarHidden` through `src/app/api/users/preferences/route.ts`, which ignores it while the flag is off for that person, so it survives reload and other devices. Everyone starts visible; flag Off always shows the rail even if hidden was saved. Phones have no rail, so nothing changes there. Proof: hide, reload, check the rail is still gone and `getComputedStyle(document.documentElement).getPropertyValue('--app-shell-rail-w')` is `0px`; press the arrow tab and check the rail is back. Clean up by showing the rail again.

## How to get to it (user POV)

`https://app.hypertask.ai/project?id=<id>` for a board; `/detail/project-<id>` is a task-detail
path that redirects there (`src/lib/boardRoutePath.ts:11-24`,
`src/app/detail/[...slug]/page.tsx:74-78`). Real selector:
`.kanban-column-title`, `src/components/PageComponents/Kanban/KanbanSectionComponents/section.tsx`,
per `e2e/smoke/prod.spec.ts`), `/all-tasks` for the task list (`#users-list`),
or the board/table/calendar view switcher inside a board. Switching boards
from the sidebar is the `switch-boards` journey. Board
routes are `src/app/[...boardURL]/page.tsx`. Open `/settings/board` for
board settings. It redirects to board general unless the path names
board-ai, board-skills, board-files, board-members, or board-agents.
Calendar is the rail button Go to calendar, or G then C. Settings,
Calendar is where Google Calendar connects. G then B is Go to task board.

## Driving it with agent-browser

`agent-browser`, headless, `?realtime=on` on the board URL. Open a board,
switch views, then switch to a second board and back, since the bugs below
cluster around what happens on that second switch, not the first load. The
rail switches views by accessible name: Board layout, Table layout, Go to
calendar (`src/components/PageComponents/Kanban/HeaderComponents/AppShellRail.tsx:254,271,301`).
The table view is a div grid, not a `<table>`, so assert its header row
(`TICKET TITLE ASSIGNEE`) and the `surface=table` address rather than a tag.
The first draw can still say `Loading Board controls`, so wait for a saved-view
tab before reading the board.

### Table grouping and group actions

With `htpr-8974-table-group-modes` enabled (Owner + QA), open a board's table view.
Choose **Group table → Tags**; select Mobile, Desktop and Agent Features in that order.
Check the search and counts; empty tags stay absent. Each ticket belongs to its first
selected tag, exactly once, with unmatched tickets in **Other** at the end.
Open a header's **Group actions** button. **Hide this group** removes that group,
not just its rows, and must not move its multi-tag tickets into another group.
**Filter to this group** leaves exactly that group's original membership, including
when filtering Other. Reload after both actions. **Group table → Show all groups**
restores the same tag order and memberships, even after every group was hidden.
On phones, use **Show all groups** above the table instead: it must remain reachable
when the last group is hidden and after reload. It disappears after restoring groups.
Repeat hide/filter in Column, Assignee, Priority and Size, including with table sorting
active. Changing grouping clears the previous group's visibility restriction.
Save a private QA view and reload; check that another view and the board layout
remain unchanged. Restore the QA account's original view and remove only that fixture.
Capture desktop and phone in Light, AMOLED and Graphite 2, plus the action menu.
Flag-off users retain the existing grouping with no actions or visibility restriction.
CI behavior coverage: `tests/htpr-8974-table-groups.test.ts`.

**Hands-free drive:**
`node .claude/skills/verify-qa/scripts/board-drive-live.mjs <folder> --base http://127.0.0.1:3100 --state <storageState.json>`
Checks columns, cards, saved drag and all four themes.
Prints PASS/FAIL per step and `board ok`. Loopback only.
`--break columns` must print `negative control ok`.
Run hosted with `scripts/verify-qa <branch> hands-free-drives`.

### Bulk archive selected cards

With `htpr-9066-bulk-archive` on, select 50 owned fixtures in one test-board column and press Ctrl+E.
Record the screen: one `/api/tasks/bulk-archive` request, all 50 hidden within five seconds, none back
after a stale refresh or reload, with Running-only off and on. Failed cards stay selected and named.
Flag-off users keep the existing per-card path.

### Bulk move between boards

With `htpr-8737-bulk-move-board` on for Owner + QA, use two writable boards. On the
source board, select three tickets, including a parent and its child. Open
Ctrl+K, choose **Move selected tasks to board**, then pick the target board
and an active column. Check all three leave the source. Reload the source
and check they remain absent. Open the target and reload it; check all three
are in the chosen column and the child still belongs to its parent.

Repeat with a ticket the actor cannot move and one they can. Check the failed
ticket stays selected and is named in the error. Reload both boards and check
only the permitted move persisted. As a user without the flag or write access,
check the bulk endpoint refuses the request and neither board changes.

### Coverage drives for the remaining board flags

Open a signed-in board. For `/settings/board`, confirm the address becomes the board-general settings URL, then open board-ai from the path and confirm that section. Flag off means the control is absent. Do not change another account's saved view.

Google Calendar: Settings, Calendar. With `htpr-3533-google-calendar` on, the Google Calendar card shows Connect or Disconnect. Off, the card is absent. Do not disconnect a calendar you did not connect for this check.

Ticket prefix: with `htpr-6868-ticket-prefix` on, Create Board shows Ticket prefix, and Board, General shows the same field. Blur saves. The hint names PREFIX-123 and says old IDs keep working. A duplicate prefix in the team is refused. Restore the QA board's prefix.

Agent pulse: with `htpr-7339-agent-pulse-dot` on, a fresh working agent shows a pulsing 6px dot on the card chip and the ticket header. Waiting for you holds the waiting colour and does not pulse. A stale status shows no chip. Off, the text remains and the dot is gone.

Desktop first paint: with `htpr-7406-desktop-server-board` on, reload a desktop board while chat is open or pinned. The board is in the first response, with the chat column space reserved. Off, that server board is skipped while chat is open.

GitHub on a board: with `htpr-7515-connect-github-per-board` on, Ctrl+K lists Connect GitHub and Settings keeps GitHub. Off, the command is hidden and the GitHub settings section returns to MCP. With `htpr-8951-board-github-repos` also on, GET `/api/mcp/projects/<projectId>/github` lists the board repositories and PUT replaces them. Either flag off returns 404 not_found. Do not attach a private repository to a shared board.

First task: with `htpr-7549-first-task-pointer` on, a new owner's seeded board shows Write your first task here under the starter column. The button opens compose. Add a real task and the pointer leaves. Off, it never appears.

Saved cache size: `htpr-7555-persist-size-once` has no screen. On, an unchanged query is not measured again. Off, every cache event measures it. Compare the two paths in the persist check, not in the browser.

G then B: with `htpr-7588-board-shortcut-from-device` on, press G then B while the board list is already loaded. The board opens without waiting for a new list request. Off, the same keys wait for the list.

First card draw: with `htpr-7644-board-cards-first-draw` on, reload a board whose card code is cached. The first paint is the real card, not the grey placeholder. Off, the placeholder comes first.

Shared card data: with `htpr-7677-board-card-data-once` on, reload and confirm Draft marks and running timers still match, with one drafts read and one timers read for the board. Off, each card reads both.

Calendar controls: with `htpr-7962-calendar-control-state` on, the filter button's accessible name is Filter, off or Filter, N active, and sort is Sort, off or Sort, by the mode. Off, the names are Show filter options and Show sorting options. The active icon stays raw blue.

Kanban cleanup: with `htpr-8255-kanban-cleanup` on, cards and columns are 4px radius, Graphite 2 thumbs are square, and desktop avatars are 20px. Off restores the previous radius, thumb, and shadow.

Leave out columns: with `htpr-8536-section-not-filter` on, an agent list or search with filter.section_not set to one column title omits that column. The same call with filter.section as well is a validation refusal. Off, the exclusion is ignored.

Group by tag: with `htpr-8630-table-group-by-tag` on, open the table and Group table. Column and Tags are listed. Choose Tags, reload, and the same grouping remains. Off, Group table is absent unless `htpr-8974-table-group-modes` is on. Restore the view's grouping.

Instant bulk archive: with `htpr-8928-bulk-archive-instant-hide` and `htpr-7137-bulk-archive-undo-all` on, select two disposable cards and archive. They leave the column before the request finishes. A failed card comes back selected and named. One card does not take this path. Undo restores the fixtures, then delete only those fixtures.

Shift+A: with `htpr-8929-column-select-all` and `htpr-7260-kanban-select-all` on, focus a column and press Shift+A. Every card in that column is selected, and a repeat while held does not select again. Commands and the shortcuts panel both show Select all in this column. Esc clears. Off, Shift+A does nothing.

Border select: with `htpr-8960-border-only-select` on, cards show no checkbox. Shift+click or X selects. A later click toggles. The selected card has the blue border. Off, the checkbox returns.

Open actions colour: with `htpr-8961-selection-bar-button` on, select a card. Open actions is the neutral filled button. Off, it is indigo. The words stay Open actions.

Mouse multiselect: with `htpr-8976-mouse-multiselect` on, open a board. Ctrl+click a card and it is selected without a new tab. Ctrl+click a second card and both are selected. Shift+click a later card and every card between them is selected, across columns. Click empty column space and the selection clears. The board selection bar shows `Ctrl+click or Shift+click for more` the first time on desktop only; phones never show it. This hint is not on My Tasks and is not an API or agent-chat response. Plain click still opens the card. Off, Ctrl+click opens a new tab again. Drives `src/components/PageComponents/Kanban/KanbanHomepageComponents/KanbanBulkActionBar.tsx` and `src/components/PageComponents/Kanban/KanbanTaskComponents/TaskDraggableContainer.tsx`.

Calm cards: with `htpr-8970-calm-cards` on, a card has 4px corners, one avatar stack, at most two tags, no brain- or design-pass tag, and no In inbox pill. Off, the pill and the third tag return.

Table sort and columns: with `htpr-8973-table-sort-columns` on, use the table Sort button and a column header. Both change the same stack. Reload the view and the stack and the visible columns remain. Off, Sort opens the board sort, and columns stay the shared browser set. Restore the QA view's sort and columns.

### Hands-free drive on production

```bash
node .claude/skills/verify-qa/scripts/feature-map-drive.mjs boards-and-views --dir /tmp/feature-map-drive
```

Prints `PASS` or `FAIL` per step, writes `result.json` and screenshots into `--dir`, and ends with
`boards-and-views ok`. It refuses any base except `https://app.hypertask.ai`, uses the `qa-login` identities,
creates only fixtures its own cleanup removes, and never prints a cookie, token or email address.

## Gotchas

- Known failing on production, tracked in [HTPR-9583](https://app.hypertask.ai/detail/project-15/9583).
- Board switching leaving stale state behind ([HTPR-6627](https://app.hypertask.ai/detail/project-15/6627), "make shallow
  board switch permanent"), previously flagged behind a flag until proven
  stable.
- Realtime subscriptions silently dying after a switch ([HTPR-6565](https://app.hypertask.ai/detail/project-15/6565) shipped
  as #685, was reverted, and needs re-verifying if it lands again;
  [HTPR-6566](https://app.hypertask.ai/detail/project-15/6566) for the webhook-chat half, also reverted once).
- Filters not applying immediately ([HTPR-6595](https://app.hypertask.ai/detail/project-15/6595)).
- Column save-view retries looping on an empty column ([HTPR-6588](https://app.hypertask.ai/detail/project-15/6588),
  [HTPR-6550](https://app.hypertask.ai/detail/project-15/6550)).
- Focused card position resetting on board reload ([HTPR-6333](https://app.hypertask.ai/detail/project-15/6333), "snap board
  left when focused card still fits").

### What proof to collect

Before/after screenshot of the board in its normal state, plus a **reload
check**: after the action, reload the page and confirm the change (filter,
column state, focused card) survived the reload, not just the live DOM. Most
of the bugs above only showed up after a refresh or a second board switch.

### First agent connection

https://app.hypertask.ai/detail/project-15/9752 permanently removes the inline Connect your agent card above board columns and tables. Record the inline path as unreachable rather than enabling it or failing for a missing card. Users with any previous CLI or MCP connection, or a server-persisted dismissal, do not see it.

On a disposable new-user fixture, confirm Claude Code, Cursor, Codex appear first. Select a tool and use the shared onboarding CLI or MCP instructions. While the card is in view, the status checks every four seconds; hidden tabs and offscreen cards stop polling. The first connection shows the actual recorded client or the onboarding choice, plus Ask your agent to pick up the top task. Dismiss and reload, then check another device: the card stays hidden. A connection also hides it on the next visit without needing dismissal. Confirm flag-off users cannot read first-run card state or save a dismissal.

Capture waiting and connected states at 1440x900 and 390x844. Confirm only the first connection gets Your agent is connected email, naming the client with one Open your board button. The existing unique `WebhookEvent(userId, eventType)` record, with type `agent_connected_email`, durably claims one send attempt, including concurrent connects. An uncertain or failed delivery retains that claim rather than risking duplicates; it never fails agent authentication. No schema migration is required.

### Calendar loading

https://app.hypertask.ai/detail/project-15/7397: Calendar is its own route (`/calendar`, rail button "Go to calendar"), so a view switch remounts the page. Behind `htpr-7397-calendar-loading-shell` (bugfix, Everyone) the hydration guard from HTPR-6664 shows the app rail and a muted "Loading calendar…" line instead of a bare full-page "Loading...". A screenshot timed by hand misses this window; install a `MutationObserver` before clicking the rail and record the rail count and position on every mutation, with an Inbox switch as the control. Also fetch the `/calendar` HTML (the server render must contain the rail) and watch the console for React hydration errors (#418, #423, #425), which is how a timezone mismatch from HTPR-6664 would come back. On a phone the server draws the rail and the client swaps to the mobile Calendar; check for no hydration errors there too. The reusable script is `~/.local/state/vcc-evidence/HTPR-7397/calendar-shell-check.mjs` (`BASE`, `STATE`, `OUT` env vars).

### Bulk selection on the board

https://app.hypertask.ai/detail/project-15/7260 adds board select all behind `htpr-7260-kanban-select-all`. With nothing editable focused, Ctrl/Cmd+A selects every visible card; X toggles the focused card and Shift-click selects a range inside one column. The bottom bar shows the count, Archive, Assign, Tags and Move icons (44px targets on phones), Open actions and Esc. Ctrl+K with a selection lists the "N selected tasks" group first: Move to column, Assign, Set tags, Archive, Select all on board, Select all in this column, Clear selection; no Frequently used group, and Delete board or Delete column never appear under Frequently used. Ctrl+A inside a text field must keep native text selection. Move a few cards on a disposable board and reload to prove the move saved; check the flag-off account still sees the old bar ("Open actions", "Esc to clear").

https://app.hypertask.ai/detail/project-15/7263 adds phone selection behind `htpr-7263-phone-hold-select`, on for Everyone by default. Hold a card for the existing 900 ms and release within 5 px to toggle its shared selection and show the existing checkboxes and action bar. With a selection, tapping another card toggles it; after deselecting the last card, taps open details again. Hold then move beyond 5 px to drag without changing selection. Scrolling before the hold, pinch, cancellation and column dragging must not select. Desktop and flag-Off behavior stay unchanged. Verify phone jitter, scrolling, hold-release, hold-move, checkbox taps and clearing the bar on a real touch device before release.

### Cleanup

None if you only viewed and switched. If you changed a saved filter or view
on the account's own board, revert it to the account's default state.

### Column limits and card age

https://app.hypertask.ai/detail/project-15/7975 is controlled by
`htpr-7975-column-work-limits`, default Everyone. Off hides the limit
editor and count denominator, refuses limit writes on the server, and
restores stale-only ages without deleting saved limits.

Open Commands, Manage board columns, then a column's settings. Set **Work
limit** to a positive whole number, leave the field, and reload the board.
The existing column count shows active tasks / limit. Above the limit it
turns red; its accessible label says **over limit**. It remains advisory:
creating or moving a task is never blocked. Archived and deleted tasks do
not count. A saved view or filter must not hide the board's total workload.
Clear the field to remove the limit; reload to prove it stayed cleared.

Settings → Board → Staleness controls the board's age display, warning
and hot thresholds, and stale reminders. With Staleness enabled, cards
show days on board and in column, including fresh cards in muted text;
warning and hot cards retain their existing amber and red treatment.
Check both desktop and phone in all four themes. Restore the QA board's
original limit and staleness settings after the run.

### Board hygiene report

On a board, Ctrl+K → Manage tags → Board hygiene. Check the report on
1440x900 and 390x844 in all four themes. Expanding the report must not
resize the modal or change the board, labels or saved views. Reload and
reopen; counts must match the read-only `/api/projects/hygiene?projectId=N`
response. Agents use `hypertask_projects` action `hygiene`, input
`{ "project_id": N }`, or GET `/api/mcp/projects/N/manifest?include=hygiene`.

Report all board tags, since project/category tag classification is not
stored. Only a public view filtering solely one tag covers that tag.
Private views and views with extra filters never hide missing shared views.
Open means Normal tickets outside done/deleted columns; null-column
tickets count toward untagged. Idle means no ticket update for seven days.
With `htpr-7975-column-work-limits` on, the report uses saved column
limits and counts how many columns exceed them. Off retains unknown
limits; `null` is unknown, not zero. Confirm other boards return 404 for outsiders.

Use a QA-owned scratch board for known labels and tickets. Compare label
and view lists before and after reading. This report never repairs data.

### MCP duplicate view titles

Creating a view with an existing title must return the same readable
400 refusal, without changing the existing view or board default.
For https://app.hypertask.ai/detail/project-15/7985, verify through both
`POST /api/mcp/view` and `hypertask_views` action `create` on `/mcp`.
Use a disposable QA-owned view, list it before and after, and remove only
that fixture. Duplicate refusals log warnings; unexpected storage failures
must still log errors. Local behavior coverage:
`node --test tests/htpr-7985-duplicate-view-logs.test.cjs`.

### MCP board-list sorting

For https://app.hypertask.ai/detail/project-15/8017, list boards through
`GET /api/mcp/projects` and `hypertask_projects` action `list` on `/mcp`.
Default/title and `createdAt` sorts must still return accessible boards;
check descending order and cursor continuation. Boards have no update-time
field: `sort_by=updatedAt`, `sort=updatedAt:desc`, and
`filter.updated_since` must return readable validation refusals, not server
errors. Check both JSON and dotted filter query parameters. Unsupported
sort directions must also fail before database access. These reads need
no fixtures or cleanup. Local behavior coverage:
`node --test tests/htpr-8017-project-list-sort.test.cjs`.

### Repeated keyboard archive stays in its column

For https://app.hypertask.ai/detail/project-15/8039, create two disposable
columns on QA 985's sandbox (7049). Put two prefixed fixtures in Done and
one in AI Review. Focus the first Done card after hydration settles.
Press Ctrl+E repeatedly, then hold it: only the Done fixtures may archive.
Focus must stop when Done empties, not jump to AI Review. Reload and read
`POST /api/projects/boardTasks`: the AI Review fixture must remain Normal.
Check a single archive and Undo restore the same fixture. Manual keyboard
navigation into AI Review must still work. Capture desktop and phone
shots, plus the main path video. Delete only the created fixtures and
columns afterward. Flag: `htpr-8039-archive-column-boundary` (bugfix, Everyone).

### MCP permanent board deletion

For https://app.hypertask.ai/detail/project-15/8075, the released deletion
path no longer depends on a feature flag. `POST /api/mcp/projects/archive`
with `{ "project_id": N, "status": "Deleted" }` still requires a write-capable,
board-scoped caller and the existing owner's/admin's deletion permission.
Archive (including omitted status) and Normal still use the quota-aware
status controller.

Run `npm run test:file -- tests/mcp-project-delete.test.cjs` for the actual
POST handler: deletion with flag services unavailable, unauthenticated and
out-of-scope refusals, controller permission refusals, archive and restore.
On production, use only invalid IDs or an inaccessible board to verify the
refused path, and reload an accessible board to prove it remains available.
Do not delete or archive shared production boards. Successful destructive
deletion is covered locally, not claimed as live verification.
### Blocked by me

Every board includes the built-in **Blocked by me** view, including an empty
board. Select it from the existing desktop tabs or phone view picker. It matches
`waitingOnUserId` to the signed-in viewer, not the task assignee or the
board owner. Tickets blocked by another person, unblocked tickets, and
blocking-task dependencies alone stay out. Set, clear, and reassign a
blocker on QA-owned fixtures; check the view and count after each change,
then reload and switch boards. Check a second account sees its own blockers.
Capture desktop and phone in all themes. With `htpr-7804-blocked-by-me`
Off, the view disappears and any active selection returns to the saved
view; resetting view order must not bring it back. Delete only the fixtures
created for this check.

### MCP missing view labels

For https://app.hypertask.ai/detail/project-15/8094, submit a unique view
name with an absent `filters.label_names` value through
`POST /api/mcp/view` and `hypertask_views` action `create` on `/mcp`.
Both must return the readable missing-label refusal. List views before and
after: no view or board-default change is allowed. Existing labels still
save their filter. Expected label refusals log warnings; unexpected storage
failures must still log errors. Local behavior coverage:
`node --test tests/htpr-7985-duplicate-view-logs.test.cjs`.

### Visible archive focus order

For https://app.hypertask.ai/detail/project-15/8149, use QA-owned fixtures
in one column: fourteen matching cards, interleaved with cards hidden by
**Find in view**, plus a matching card in another column. Press Ctrl+F,
filter the titles, and press Enter to leave search without clearing it.
Focus the first matching card and press Ctrl+E fourteen times. After each
archive, focus must select the next visible card, never a hidden cached
neighbor. Archiving the last visible card selects the visible card above;
exhausting the column focuses its outer `.section-container`, not the body
or another column. Held Ctrl+E must still archive only once. Undo restores
the same card; reload must retain hidden cards and the neighboring column.

Flag `htpr-8149-archive-focus-order` defaults to Everyone. Off retains the
old cached-card focus path; cover both paths in targeted tests without
switching production flags. Collect desktop and phone theme captures and
the archive-request/focus sequence. Remove only the fixtures created.

### Agent creator filter

With `htpr-7865-agent-creator-filter` enabled, open board filters, then
**Created by**. The existing people picker also lists active agents.
Choose an agent: only that agent's created tickets remain, not its owner's
or another agent's. Choose the owner: agent-created tickets stay excluded.
Save the view, reload its URL, and verify the same rows and view count.
Combine Created by with Priority under ANY and ALL. Check archived rows
and a ticket update still respect the selected creator. With the flag off,
agent choices disappear and existing human filters restore owner matching.
Calendar and My Tasks retain their existing creator picker.
### Empty views with hidden empty columns

For https://app.hypertask.ai/detail/project-15/7807, use a QA-owned saved
view with empty columns set to Hidden. With `htpr-7807-empty-view-columns`
(Everyone), an empty view shows its existing visible columns rather than
the empty-board help screen. Explicitly hidden columns remain hidden.
Add a disposable task: other empty columns hide again. Remove the fixture:
empty columns return. Reload and switch views away/back; the saved Hidden
setting must remain unchanged. Check desktop and phone in all four themes.
With the flag off, the original empty-state behavior remains. Builtin views
that exclude every section and boards with no visible columns stay unchanged.

### Agent status chips

After https://app.hypertask.ai/detail/project-15/8161, agent status chips
are permanent. `POST /api/projects/boardTasks` includes `agentStatus` for
every authorized task (null when no recent active run exists). Board access
checks must still happen before task or agent-run reads. On a board with an
active run, reload and confirm one chip names the agent and its current step.
Reports older than six hours stay hidden; an empty board shows no chips.
Run activity refresh remains throttled per card; lifecycle start/stop bypass
the throttle. Do not change flags or stop another agent's run for this check.
If the QA board has no active run, record the positive chip as unreachable;
use the null-status payload, empty chip rendering and CI's real component
and controller tests as the closest checks.

### Card hover layout

https://app.hypertask.ai/detail/project-15/8629 uses `htpr-8629-kanban-hover-layout` (bugfix, Everyone). In porcelain, AMOLED and graphite-2, compare card ID, title, parent row and notification positions before and during hover; none should move. Check plain, active and blocked cards, including column edges: the hover checkbox must not cover content or clip. Click it, use X on a focused card, and check selected and selection-mode cards retain their inset checkbox. With the flag off, confirm the former hover inset returns. Capture each theme and both flag states on an isolated fixture.

### Card People visibility (HTPR-9026)

With `htpr-8971-card-settings` and `htpr-9026-card-people` enabled, open
Board menu > Card settings. People is enabled by default, including for
preferences saved before the People switch existed. Name has no switch.
Switch People off, return to a board containing human and agent assignees,
and confirm both disappear while task names and other selected parts stay.
Reload the board and settings; People remains off. Switch it on and confirm
both kinds of assignee return without changing assignments. Check Light,
AMOLED and Graphite 2 on desktop and phone. Switches use 4px corners.
Without either flag, cards keep showing their assignees even if a saved
People choice is false. Restore the QA account's preferences afterward.

### Card settings on reload (HTPR-9097)

With `htpr-8971-card-settings` enabled and every card part off, reload a board
five times. Every frame of a reload draws cards with no detail parts: no ticket
number, people, inbox icon, comments, sub-tasks, priority, size, due date, tags,
staleness or blocked edge appears and then disappears. With tags on and the
rest off, a reload draws the tag row on its first frame. Change a part in Board
menu > Card settings and the cards update without a reload. Restore the QA
account's parts afterwards.

### Quick tips bar (HTPR-9018)

With `htpr-9018-quick-tips` on, open a board at 1440x900. The bar at the
bottom shows six tips in this order: Command center, Move (J K), Add task,
Quick add, Archive, Search. One tip carries the `J` and `K` keycaps together,
so the bar reads nine keycaps in total. Thin 1px rules separate the tips and
one more sits before the link. The keycaps use the same fill as the Command
center keycaps, the bar's corners are 4px, and no round dot is left in
`src/components/Global/BottomSettings_QuickTips.tsx`. The bar ends with
**All shortcuts**; click it and the shortcuts panel opens over the board
while the Command center stays closed. Press Escape to close. Check the bar in
Light, AMOLED and Graphite 2. With the flag off the bar keeps today's eight
round dots and nine tips, including Change Board. The bar is hidden on a
phone, so a phone check must record it as unreachable, never as a failure.
