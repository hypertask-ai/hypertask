# Boards and views

## Sub-features

- `board-views-wrap-toggle` Desktop board view tabs wrap onto new lines by default. Manage views adds an **Overflow hidden** switch (default off) to restore the single-row scrolling bar.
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
- `board-catch-all` Board URLs come from `src/app/[...boardURL]`, starting at `src/app/[...boardURL]/page.tsx` and the no-board empty state `src/app/[...boardURL]/NoBoardsEmptyState.tsx`, rendered through `src/app/[...boardURL]/LandingPage.tsx`, `src/app/[...boardURL]/LandingPageSection.tsx`, `src/app/[...boardURL]/landingBoardLifecycle.ts`, `src/lib/boardStartup/landingBoardEffects.ts` and `src/app/[...boardURL]/useLandingSectionState.ts`. `/project` with an id opens the board. One segment `project-<id>` redirects to `/project?id=<id>`. Any other path is not found. No session cookie sends the visitor to `/login`. A user with no board sees the empty state.
- `board-settings-route` `/settings/board` redirects into board settings. The path may name board-general, board-ai, board-skills, board-files, board-members, or board-agents. Any other section, and a bare `/settings/board`, opens board general.
- `google-calendar-sync` Settings, Calendar shows a Google Calendar card. Connect starts the link. Disconnect starts removal.
- `ticket-prefix` Create Board shows Ticket prefix, and Board, General lets an editor change it (flag retired; always on). A prefix is 2 to 5 letters or numbers and starts with a letter. The hint says tickets read like PREFIX-123 and old IDs keep working. A prefix already used on another board in the team is refused.
- `agent-pulse-dot` Retired OFF (`htpr-7339-agent-pulse-dot`); `pulse={false}`. The agent chip keeps its text and renders no pulse dot.
- `desktop-server-board` A desktop first load draws the board when chat is open or pinned, and the chat column width is already reserved (flag retired; always on).
- `github-per-board` With `htpr-7515-connect-github-per-board` on for Owner + QA, Commands lists Connect GitHub and Settings keeps the GitHub section. Off hides that command and sends the GitHub settings section back to MCP. Existing pull-request routing stays.
- `first-task-pointer` For the owner, a writable unfiltered seeded column that still has only the starter task shows Write your first task here. The button opens the compose palette. A real task, a filter, or a read-only board hides it.
- `persist-size-once` Always on (flag `htpr-7555-persist-size-once` retired): unchanged saved query data is not measured again on every cache event. There is no screen. Same filters and the same byte limit.
- `board-shortcut-from-device` Always on (flag `htpr-7588-board-shortcut-from-device` retired): G then B (Go to task board) opens the board at once when that board is already in the list on the device, and refreshes the list in the background. The G-then-key timing lives in `src/lib/keyboard/globalGShortcuts.ts`.
- `favorite-board-double-tap` Alt+1 to Alt+9 (Ctrl+1 to Ctrl+9 on Mac) opens that favorite board on its last open view. Pressing the same digit again within 450 ms opens the board's first view tab. Holding the key, or pressing two different digits, never counts as a double tap. Works from another board, a later view tab, Table, Inbox and a task page. Drives `src/components/ProviderGlobal/GloablProviders.tsx`, `src/hooks/General/useFavoriteBoardDoubleTap.ts`, `src/lib/keyboard/favoriteBoardTap.ts` and `src/hooks/Homepage/Views/useViewCyclingShortcuts.ts`.
- `board-cards-first-draw` Always on (flag `htpr-7644-board-cards-first-draw` retired): a column whose card code is already loaded draws real cards on the first draw.
- `board-card-data-once` The board reads drafts and running timers once and shares them with every card, and each card takes its Draft mark from the board. The choice is fixed when the board opens (flag retired; always on). Drives `src/components/PageComponents/Kanban/KanbanHomepageComponents/Homepage.tsx`, `src/components/PageComponents/Kanban/KanbanTaskComponents/TaskTagsRow.tsx` and `src/components/PageComponents/Kanban/KanbanTaskComponents/task.tsx`.
- `calendar-control-state` The calendar Filter button is named Filter, off or Filter, N active, and Sort is named Sort, off or Sort, by the mode. The active icon colour on this page stays the raw blue.
- `section-not-filter` An agent task list or search accepts filter.section_not as column titles to leave out. Combining it with filter.section, section, or section_id returns a validation refusal (`htpr-8536-section-not-filter` retired in Bulk Sweep 24; always on).
- `table-group-by-tag` Table view shows Group table. The menu lists Column and Tags. Tags groups rows by tag and saves that grouping on the view.
- `bulk-move-board` Selected tickets can move to another board. The drive is under Bulk move between boards.
- `bulk-archive-instant-hide` Archiving more than one selected card clears the selection and hides those cards before the save finishes. Failed cards return selected and are named. One card stays on the existing archive path (flag retired; always on).
- `column-select-all` Shift+A selects every card in the focused column, else the hovered column, else the last focused card's column (flag retired; always on). Commands shows Select all in this column with Shift+A, and the shortcuts panel lists it under Board. A held key selects once.
- `board-github-repos` With `htpr-7515-connect-github-per-board` on for Owner + QA, an agent can read and replace the board's GitHub repositories at `/api/mcp/projects/<projectId>/github`. Off returns 404 not_found.
- `border-only-select` Board cards have no selection checkbox. Shift+click or X starts a selection. A click toggles a card while a selection exists. The selected card draws a one-pixel `!outline-hypertasks-purple` border on its own edge instead of an inset ring (`htpr-8960-border-only-select` and `htpr-7614-selected-card-border` retired; always on).
- `selection-bar-button` Open actions on the board selection bar uses the neutral filled button. The label stays Open actions.
- `mouse-multiselect` Ctrl+click or Cmd+click on a card adds or removes it and does not open a new tab. Shift+click selects every card from the last clicked card to this one, in board order across columns. A click on empty board space clears the selection, and the selection bar shows one short hint the first time on desktop. Plain click opens the card, middle click opens a new tab, and Esc clears (flag retired; always on).
- `calm-cards` Cards use 4px corners and one avatar stack. Tags stop at two, and brain- and design-pass tags stay off the card. The In inbox pill is hidden. The agent status line on the tag row is hidden.
- `card-title-wrap` Board cards (`src/components/PageComponents/Kanban/KanbanTaskComponents/KanbanTaskCard.tsx`) wrap card titles cleanly across lines without clipping (flag retired). The same card draws phone My Tasks, which hands it the saved card details through `sentCardParts` (`src/hooks/General/useCardParts.ts`); boards leave that out and keep their own first picture, so labels show at once in both places.
- `finished-first-cards` With `htpr-10662-finished-first-cards` on (Everyone), boards with 40 or more tickets draw the visible cards and the next screen down in their finished design from the first paint (`src/components/PageComponents/Kanban/KanbanTaskComponents/TaskCardPreview.tsx`). Open such a board at 1440 and 390 px wide: no visible card changes its text style, height or position while the board loads, and a click on a card or its chips opens the ticket. On desktop every visible column has its final width from the first paint (`src/lib/boardStartup/columnTracks.ts`), also while the page is still arriving. A first card is not drawn again when the board around it updates. Off restores the light first cards and the late column widths.
- `first-screen-owner` The board and inbox reuse the server's first-screen data only when it matches the signed-in account, the open page and the open board (`src/lib/firstScreen/SurfaceContext.tsx`); otherwise they load normally. Open a board, then the inbox, then a second board: each shows its own content. Test: `tests/first-screen-components.test.cjs`.
- `sticky-column-heading` A Kanban column heading stays above its cards while the column scrolls (`htpr-8628-kanban-sticky-header` retired in Bulk Sweep 16; always on).
- `fitted-card-height` Loading columns size skeletons and placeholders from the card height production draws for the same card (`src/components/PageComponents/Kanban/KanbanSectionComponents/section.tsx`, `src/lib/boardStartup/taskCardHeight.ts`; `htpr-9889-board-card-stability` retired in Bulk Sweep 16; always on).
- `board-card-bounce` A column draws its cards once the task module is loaded and the card parts are known, and holds them until then so no card flips from the 76px placeholder to the real card (`src/components/PageComponents/Kanban/KanbanSectionComponents/section.tsx`; `htpr-9901-board-card-bounce` retired in Bulk Sweep 17; always on).
- `table-sort-columns` The table Sort button and a column header share one sort stack. Each view stores its own stack and columns. Switching to another view and back keeps them.
- `quick-tips-bar` The quick tips bar at the bottom of a board (`src/components/Global/BottomSettings_QuickTips.tsx`) shows six tips: Command center, Move (J K), Add task, Quick add, Archive, Search. Thin 1px rules sit between them, the keycaps use the command menu style, the bar has 4px corners, and an All shortcuts link at the end opens the shortcuts panel. The shortcut list itself lives in `src/components/Global/ConstantsQuickTips.ts`.
- `commands-palette-permanent-layouts` The Ctrl+K palette in `src/components/Modals/commands/HTC/commands.tsx` always draws the Commands mode tab row inside the panel above the composer and above the search box, Search as a filled inset box with no separator lines, and the build id on the palette and on New Task. Board commands always list column archive. `htpr-7907-column-archive`, `htpr-8931-ctrlk-integrated-tabs`, `htpr-8943-ctrlk-tabs-on-top`, `htpr-8947-ctrlk-no-footer` and `htpr-8954-ctrlk-filled-search` are retired, so there is no switch to turn any of this off. Proof: press Ctrl+K, check the tab row sits inside the panel above the search box in both modes and that a column menu offers Archive column.
- `board-mobile-layout-stability` Nothing jumps while a board loads. Loading cards in `src/components/PageComponents/Kanban/KanbanSectionComponents/section.tsx` take the real card height (76px plus the placeholder's metadata and subtask rows, no subtask rows when the board hides subtasks) instead of 100px, and the column count uses tabular digits. The view tabs in `src/components/PageComponents/Kanban/HeaderComponents/ViewTabsBar.tsx` stay on one row that scrolls sideways with arrow buttons instead of wrapping when views and tags arrive. Phone buttons and `/search` are in [mobile.md](mobile.md) and [search.md](search.md).
- `hide-left-sidebar` Ctrl+K lists Hide left sidebar (Show left sidebar while hidden) in App shell surfaces, and Ctrl+\ (Cmd+\ on Mac) does the same on desktop. Hidden removes the left rail (`src/components/PageComponents/Kanban/HeaderComponents/AppShellRail.tsx`), sets `--app-shell-rail-w` to 0px so pages use the full width, and leaves a small arrow tab in the middle of the left edge that shows the rail again. The palette entry lives in `src/components/Modals/commands/HTC/commands.tsx`. The choice is saved per person as `UserSetting.leftSidebarHidden` through `src/app/api/users/preferences/route.ts`, so it survives reload and other devices. Everyone starts visible. Phones have no rail, so nothing changes there. Proof: hide, reload, check the rail is still gone and `getComputedStyle(document.documentElement).getPropertyValue('--app-shell-rail-w')` is `0px`; press the arrow tab and check the rail is back. Clean up by showing the rail again.
- `sidebar-favorites-menu` The left rail favorites dropdown (`src/components/Modals/ManageFavorites/index.tsx`) keeps light-gray borders and white-on-black menu text, caps the menu to the room below or above its trigger, and repositions without scrolling the list into view. Adding a favorite, resetting a slot and opening a board still post or open as before (`htpr-7510-favorites-menu-contrast` retired in Bulk Sweep 21; always on).
- `save-view-modal` Save View on a board with unsaved view changes, or on My Tasks, opens `src/components/Modals/ViewModals/SaveViewModal.tsx`. A new view needs a name; an empty name shows Give your view a name first and saves nothing.
- `edit-smart-split` Editing a smart split from Manage views opens `src/components/Modals/ViewModals/SmartSplitModal.tsx`. An empty name, an empty prompt, or a prompt over 1,000 characters shows an error and saves nothing.
- `card-shortcuts` Keys pressed on a focused board card, such as open, move and star, run through `src/components/PageComponents/Kanban/KanbanTaskComponents/kanbanTaskHelpers.ts`. Board cache updates go through `src/hooks/MultiPages/useUpdateTaskInBoards.tsx`.
- `board-popups-load-on-open` The sort, save view, all views and manage views pop-ups load their code only when opened, from `src/components/PageComponents/Kanban/HeaderComponents/PriorityHeaderKanban.tsx`, `src/components/PageComponents/Kanban/HeaderComponents/SaveViewHeaderKanban.tsx` and `src/components/PageComponents/Kanban/HeaderComponents/ViewsHeaderKanban.tsx` (flag retired; always on). Opening a board requests none of them.
- `first-task-pointer-shared-read` The starter pointer in `src/components/PageComponents/Kanban/KanbanSectionComponents/FirstTaskPointer.tsx` and the connect agent overlay share one `/api/projects/first-task-pointer` read per board (flag retired; always on).

## How to get to it (user POV)

`https://app.hypertask.ai/project?id=<id>` for a board; `/detail/project-<id>` is a task-detail
path that redirects there (`src/lib/boardRoutePath.ts:11-24`,
`src/app/detail/[...slug]/page.tsx:80-84`). Real selector:
`.kanban-column-title`, `src/components/PageComponents/Kanban/KanbanSectionComponents/section.tsx`,
per `e2e/smoke/prod.spec.ts`), `/all-tasks` for the task list (`#users-list`),
or the board/table/calendar view switcher inside a board
(`src/components/Modals/ViewModals/ViewsForBoardModal.tsx`). Switching boards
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
calendar (`src/components/PageComponents/Kanban/HeaderComponents/AppShellRail.tsx:273,286,314`).
The table view is a div grid, not a `<table>`, so assert its header row
(`TICKET TITLE ASSIGNEE`) and the `surface=table` address rather than a tag.
The first draw can still say `Loading Board controls`, so wait for a saved-view
tab before reading the board.

### Table grouping and group actions

Open a board's table view.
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
CI behavior coverage: `tests/htpr-8974-table-groups.test.ts`.

**Hands-free drive:**
`node .claude/skills/verify-qa/scripts/board-drive-live.mjs <folder> --base http://127.0.0.1:3100 --state <storageState.json>`
Checks columns, cards, saved drag and the Porcelain, Graphite and AMOLED themes.
Prints PASS/FAIL per step and `board ok`. Loopback only.
`--break columns` must print `negative control ok`.
Run hosted with `scripts/verify-qa <branch> hands-free-drives`.

### Bulk archive selected cards

Select 50 owned fixtures in one test-board column and press Ctrl+E.
Record the screen: one `/api/tasks/bulk-archive` request, all 50 hidden within five seconds, none back
after a stale refresh or reload, with Running-only off and on. Failed cards stay selected and named.

### Bulk move between boards

Use two writable boards. On the source board, select three tickets, including a parent and its child. Open
Ctrl+K, choose **Move selected tasks to board**, then pick the target board
and an active column. Check all three leave the source. Reload the source
and check they remain absent. Open the target and reload it; check all three
are in the chosen column and the child still belongs to its parent.

Repeat with a ticket the actor cannot move and one they can. Check the failed
ticket stays selected and is named in the error. Reload both boards and check
only the permitted move persisted. As a user without write access, check the
bulk endpoint refuses the request and neither board changes.

### Coverage drives for the remaining board flags

Open a signed-in board. For `/settings/board`, confirm the address becomes the board-general settings URL, then open board-ai from the path and confirm that section. Flag off means the control is absent. Do not change another account's saved view.

Google Calendar: Settings, Calendar. The Google Calendar card shows Connect or Disconnect. Do not disconnect a calendar you did not connect for this check.

Ticket prefix: Create Board shows Ticket prefix, and Board, General shows the same field (flag retired; always on). Blur saves. The hint names PREFIX-123 and says old IDs keep working. A duplicate prefix in the team is refused. Restore the QA board's prefix.

Agent pulse: retired OFF (`htpr-7339-agent-pulse-dot`, `pulse={false}`). The chip shows text only, with no dot.

Desktop first paint: reload a desktop board while chat is open or pinned. The board is in the first response, with the chat column space reserved (the retired desktop-server-board flag is always on).

GitHub on a board: with `htpr-7515-connect-github-per-board` on, Ctrl+K lists Connect GitHub and Settings keeps GitHub. Off, the command is hidden and the GitHub settings section returns to MCP. GET `/api/mcp/projects/<projectId>/github` lists the board repositories and PUT replaces them. Off, it returns 404 not_found. Do not attach a private repository to a shared board.

First task: a new owner's seeded board shows Write your first task here under the starter column. The button opens compose. Add a real task and the pointer leaves.

Saved cache size: `htpr-7555-persist-size-once` retired ON (always on). There is no screen. Compare the persist check, not the browser.

G then B: retired ON (always on). Press G then B while the board list is already loaded. The board opens without waiting for a new list request.

First card draw: retired ON (always on). Reload a board whose card code is cached. The first paint is the real card, not the grey placeholder.

Shared card data: reload and confirm Draft marks and running timers still match, with one drafts read and one timers read for the board.

Calendar controls: the filter button's accessible name is Filter, off or Filter, N active, and sort is Sort, off or Sort, by the mode. The active icon stays raw blue.

Leave out columns: an agent list or search with filter.section_not set to one column title omits that column. The same call with filter.section as well is a validation refusal (`htpr-8536-section-not-filter` retired in Bulk Sweep 24; always on).

Group by tag: open the table and Group table. Column and Tags are listed. Choose Tags, reload, and the same grouping remains. Restore the view's grouping.

Instant bulk archive: select two disposable cards and archive. They leave the column before the request finishes. A failed card comes back selected and named. One card does not take this path. Undo restores the fixtures, then delete only those fixtures.

Shift+A: focus a column and press Shift+A. Every card in that column is selected, and a repeat while held does not select again (flag retired; always on). Commands and the shortcuts panel both show Select all in this column. Esc clears.

Border select: cards show no checkbox. Shift+click or X selects. A later click toggles. The selected card has a one-pixel blue outline on its own edge (`htpr-8960-border-only-select` retired; always on).

Open actions colour: select a card. Open actions is the neutral filled button. The words stay Open actions.

Mouse multiselect: open a board. Ctrl+click a card and it is selected without a new tab. Ctrl+click a second card and both are selected. Shift+click a later card and every card between them is selected, across columns. Click empty column space and the selection clears. The board selection bar shows `Ctrl+click or Shift+click for more` the first time on desktop only; phones never show it. This hint is not on My Tasks and is not an API or agent-chat response. Plain click still opens the card (flag retired; always on). Drives `src/components/PageComponents/Kanban/KanbanHomepageComponents/KanbanBulkActionBar.tsx` and `src/components/PageComponents/Kanban/KanbanTaskComponents/TaskDraggableContainer.tsx`.

Calm cards: a card has 4px corners, one avatar stack, at most two tags, no brain- or design-pass tag, and no In inbox pill.

Table sort and columns: sort with the column headers, Priority then Updated. The header row carries the sort arrows. Open another view, then come back. The stack and the visible columns remain on that view, and the other view keeps its own. Restore the QA view's sort and columns.

### Hands-free drive on production

```bash
node .claude/skills/verify-qa/scripts/feature-map-drive.mjs boards-and-views --dir /tmp/feature-map-drive
```

Prints `PASS` or `FAIL` per step, writes `result.json` and screenshots into `--dir`, and ends with
`boards-and-views ok`. It refuses any base except `https://app.hypertask.ai`, uses the `qa-login` identities,
creates only fixtures its own cleanup removes, and never prints a cookie, token or email address.

## Gotchas

- Deleting a board task first loads its sub-task ids with `getAllSubTasks` in `src/app/[...boardURL]/serverActions.tsx`, limited to tasks the signed-in person can access.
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

https://app.hypertask.ai/detail/project-15/7397: Calendar is its own route (`/calendar`, rail button "Go to calendar"), so a view switch remounts the page. Always on (`htpr-7397-calendar-loading-shell` retired): the hydration guard from HTPR-6664 shows the app rail and a muted "Loading calendar…" line instead of a bare full-page "Loading...". A screenshot timed by hand misses this window; install a `MutationObserver` before clicking the rail and record the rail count and position on every mutation, with an Inbox switch as the control. Also fetch the `/calendar` HTML (the server render must contain the rail) and watch the console for React hydration errors (#418, #423, #425), which is how a timezone mismatch from HTPR-6664 would come back. On a phone the server draws the rail and the client swaps to the mobile Calendar; check for no hydration errors there too. The reusable script is `~/.local/state/vcc-evidence/HTPR-7397/calendar-shell-check.mjs` (`BASE`, `STATE`, `OUT` env vars).

### Bulk selection on the board

https://app.hypertask.ai/detail/project-15/7260 provides board select all (flag retired; always on). With nothing editable focused, Ctrl/Cmd+A selects every visible card; X toggles the focused card and Shift-click selects a range inside one column. The bottom bar shows the count, Archive, Assign, Tags and Move icons (44px targets on phones), Open actions and Esc. Ctrl+K with a selection lists the "N selected tasks" group first: Move to column, Assign, Set tags, Archive, Select all on board, Select all in this column, Clear selection; no Frequently used group, and Delete board or Delete column never appear under Frequently used. Ctrl+A inside a text field must keep native text selection. Move a few cards on a disposable board and reload to prove the move saved; confirm the bar always shows the counted selection actions, never the old "Esc to clear" label.

https://app.hypertask.ai/detail/project-15/7263 adds phone selection (`htpr-7263-phone-hold-select` retired in Bulk Sweep 21; always on). Hold a card for the existing 900 ms and release within 5 px to toggle its shared selection and show the selection action bar. With a selection, tapping another card toggles it; after deselecting the last card, taps open details again. Hold then move beyond 5 px to drag without changing selection. Scrolling before the hold, pinch, cancellation and column dragging must not select. Desktop pointer behavior is unchanged. Verify phone jitter, scrolling, hold-release, hold-move, selection taps and clearing the bar on a real touch device before release.

### Cleanup

None if you only viewed and switched. If you changed a saved filter or view
on the account's own board, revert it to the account's default state.

### Column limits and card age

https://app.hypertask.ai/detail/project-15/7975 was controlled by `htpr-7975-column-work-limits`, retired OFF in HTPR-10430: the limit editor (`src/components/Modals/commands/manageColumn.tsx`), the count denominator and the server limit writes are gone (`wipLimit: null`), so saved limits stay stored but nothing enforces or shows them. The same window's column list edits, rename fields, last-column delete check, auto-assign name and picker options, and task count label live in `src/components/Modals/commands/manageColumnHelpers.ts`.

Open Commands, Manage board columns and confirm no **Work limit** editor appears. Settings → Board → Staleness controls the board's age display, warning
and hot thresholds, and stale reminders. With Staleness enabled, cards
show days on board and in column, including fresh cards in muted text;
warning and hot cards retain their existing amber and red treatment.
Check both desktop and phone in all four themes. Restore the QA board's
original staleness settings after the run.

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
Column limits are retired OFF (`htpr-7975-column-work-limits`), so the report retains unknown limits; `null` is unknown, not zero. Confirm other boards return 404 for outsiders.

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
columns afterward. `htpr-8039-archive-column-boundary` is retired ON (always on).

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
Capture desktop and phone in all themes. `htpr-7804-blocked-by-me` is
retired in Bulk Sweep 17 and always on, so the view cannot be hidden
(`src/components/Modals/ViewModals/ManageViewsModals.tsx`,
`src/hooks/Homepage/Views/useRenderedViews.ts`) and resetting view order keeps
it in place. Delete only the fixtures created for this check.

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

Archive focus order is permanent (flag retired in Bulk Sweep 26; always on),
so the old cached-card focus path is gone; cover the visible-card path in
targeted tests without switching production flags. Collect desktop and phone theme captures and
the archive-request/focus sequence. Remove only the fixtures created.

### Agent creator filter

Open board filters, then **Created by**. The existing people picker also
lists active agents; `htpr-7865-agent-creator-filter` is retired, so this
applies to every board.
Choose an agent: only that agent's created tickets remain, not its owner's
or another agent's. Choose the owner: agent-created tickets stay excluded.
Save the view, reload its URL, and verify the same rows and view count.
Combine Created by with Priority under ANY and ALL. Check archived rows
and a ticket update still respect the selected creator. Calendar and My
Tasks retain their existing creator picker.
### Empty views with hidden empty columns

For https://app.hypertask.ai/detail/project-15/7807, use a QA-owned saved
view with empty columns set to Hidden. An empty view shows its existing
visible columns rather than the empty-board help screen
(`htpr-7807-empty-view-columns` retired in HTPR-10722; always on). Explicitly hidden columns remain hidden.
Add a disposable task: other empty columns hide again. Remove the fixture:
empty columns return. Reload and switch views away/back; the saved Hidden
setting must remain unchanged. Check desktop and phone in all four themes.
Builtin views that exclude every section and boards with no visible columns stay unchanged.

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

https://app.hypertask.ai/detail/project-15/8629 covers the always-on card hover layout (`htpr-8629-kanban-hover-layout` retired): the card lives at `src/components/PageComponents/Kanban/KanbanTaskComponents/KanbanTaskCard.tsx`. In porcelain, AMOLED and graphite-2, compare card ID, title, parent row and notification positions before and during hover; none should move. Check plain, active and blocked cards, including column edges: no hover checkbox renders (`selectionControl={null}`; border-only selection is always on), so nothing covers content or clips. Use X on a focused card, and check selected and selection-mode cards keep the one-pixel border. Capture each theme on an isolated fixture. Board mutation toasts and the shared move picker live at `src/components/undoToast/` (`src/components/undoToast/index.tsx`) and `src/components/Modals/MoveTaskToBoard/index.tsx`. On a board the card's lightning button selects the card and opens the board menu; phone My Tasks and the phone calendar pass `commandsOpenForCard`, so the menu there belongs to the tapped card.

### Card People visibility (HTPR-9026)

Open Board menu > Card settings. People is enabled by default, including for
preferences saved before the People switch existed. Name has no switch.
Switch People off, return to a board containing human and agent assignees,
and confirm both disappear while task names and other selected parts stay.
Reload the board and settings; People remains off. Switch it on and confirm
both kinds of assignee return without changing assignments. Check Light,
AMOLED and Graphite 2 on desktop and phone. Switches use 4px corners.
Restore the QA account's preferences afterward.

### Card settings on reload (HTPR-9097)

With every card part off, reload a board
five times. Every frame of a reload draws cards with no detail parts: no ticket
number, people, inbox icon, comments, sub-tasks, priority, size, due date, tags,
staleness or blocked edge appears and then disappears. With tags on and the
rest off, a reload draws the tag row on its first frame. Change a part in Board
menu > Card settings and the cards update without a reload. Restore the QA
account's parts afterwards.

### Quick tips bar (HTPR-9018)

Open a board at 1440x900. The bar at the
bottom shows six tips in this order: Command center, Move (J K), Add task,
Quick add, Archive, Search. One tip carries the `J` and `K` keycaps together,
so the bar reads nine keycaps in total. Thin 1px rules separate the tips and
one more sits before the link. The keycaps use the same fill as the Command
center keycaps, the bar's corners are 4px, and no round dot is left in
`src/components/Global/BottomSettings_QuickTips.tsx`. The bar ends with
**All shortcuts**; click it and the shortcuts panel opens over the board
while the Command center stays closed. Press Escape to close. Check the bar in
Light, AMOLED and Graphite 2. The bar is hidden on a phone, so a phone check must record it as unreachable, never as a failure.

- Board bulk selection state: `src/lib/contexts/Kanban/BulkSelectionContext.tsx`.
