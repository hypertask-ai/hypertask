# My Tasks

## Sub-features

- `settings-button-accessible-name` Settings button accessible name.
- `scheduled-tasks` `/scheduled` (`src/app/scheduled/`, `src/app/scheduled/page.tsx`) is Tasks with Due Dates. Rows group as Overdue, Today, Tomorrow, This Week and Later. Tabs start with All Due Dates, then My Due Dates when you have any, then one tab per board.
- `my-tasks-priority-filter` My Tasks does not show the old priority filter button, and the list is not narrowed by priority.
- `drop-board-tabs` My Tasks keeps its saved view tabs and has no board tab row (`htpr-6940-drop-board-tabs` retired, always on). Scope chooses All boards or one board. Group: Board shows a section per board.
- `my-tasks-no-sideways-slide` Opening My Tasks selects the first row and leaves the table's left margin in place, also on phone. Moving down a table that is scrolled right keeps that sideways position. Check: `document.querySelector(".table-hscroll").scrollLeft` is 0 two seconds after a phone load. Lives in `src/components/PageComponents/Kanban/TableView/useTableRows.ts`.
- `my-tasks-phone-cards` Phone only, behind `htpr-10891-my-tasks-phone-cards` (Owner + QA). On, each group lists board cards with full titles, the top bar reads My Tasks and the count (`src/components/Global/MobileHeaderStrip.tsx`), the saved views (`src/app/my-tasks/MyTasksViewTabs.tsx`) and controls (`src/app/my-tasks/MyTasksViewControls.tsx`) share one row, and the columns button and the floating Back button are gone. Nothing scrolls sideways, and tapping a card opens its ticket. Cards draw their labels in the first picture: `src/app/my-tasks/page.tsx` sends the saved card details (`src/lib/kanban/savedCardParts.ts`), so no card grows later. Every control in the shared row is 44px tall. Tests: `tests/htpr-10991-my-tasks-labels.test.cjs`, `tests/htpr-10991-saved-card-parts.test.cjs`. Off keeps the table. Desktop is the table in both modes. The card itself is drawn by `src/app/my-tasks/useMyTasksPhoneCard.tsx`. Cards come from `renderCard` in `src/components/PageComponents/Kanban/TableView/TableView.tsx`; props are in `src/components/PageComponents/Kanban/TableView/tableViewShared.tsx`.
- `no-loading-text-on-reload` A reload of My Tasks (`src/app/my-tasks/page.tsx`), Tasks with Due Dates (`src/app/scheduled/page.tsx`), All tasks (`src/app/all-tasks/page.tsx`) and Search (`src/app/search/page.tsx`) draws the page at once. No "Loading..." text shows before it, because `src/components/Common/ServerDrawnBoundary.tsx` only waits when the page is opened from inside the app.

## How to get to it (user POV)

`https://app.hypertask.ai/my-tasks`, or press `g` then `m` anywhere in the
app. On a phone it is the My Tasks tab.

Scheduled tasks: Commands, Go to scheduled tasks, or press `g` then `u`.
The address is `https://app.hypertask.ai/scheduled`. A signed-out visit is sent to sign in.

## Driving it with agent-browser

`phone-shot.sh` or `agent-browser`, headless, against production. Load the
page, wait for the table, then look at what sits between the filter row and
the first table row. Scopes are hardcoded on; the only flag My Tasks reads is
`htpr-8144-phone-my-tasks`. Views, bulk selection and snooze are not
flag-gated, so running both storage states proves nothing extra for them. The
board tab row is gone for every account (`htpr-6940-drop-board-tabs` retired,
always on), so Tab and Shift+Tab no longer cycle boards and there is no flag
state to compare. The page lives in `src/app/my-tasks/MyTasks.tsx`.
On desktop, C opens task creation and Back cancels it. The list uses the
available page width beside the app rail.

Scheduled: open `/scheduled`, wait for Tasks with Due Dates, and confirm the
due-date groups. The `This Week` and `Later` headings appear only when a task
falls in them, so an absent heading with no such tasks is not a failure. Open a
row and confirm that task opens. The board tab strip here follows the same
always-on rule as My Tasks: there is nothing to see.

Board tabs: on My Tasks the board tab row is absent. Assert on
`[data-testid="my-tasks-splits-desktop"]` and
`[data-testid="my-tasks-splits-phone"]` (both zero) and
`[data-testid="my-tasks-list"]` (one). Scope and Group: Board still reach
every board. The old priority filter button is absent and the rows stay
unfiltered by priority; the table's
`PRIORITY` column header is a sort, not the removed filter button.

### Hands-free drive on production

```bash
node .claude/skills/verify-qa/scripts/feature-map-drive.mjs my-tasks --dir /tmp/feature-map-drive
```

Prints `PASS` or `FAIL` per step, writes `result.json` and screenshots into `--dir`, and ends with
`my-tasks ok`. It refuses any base except `https://app.hypertask.ai`, uses the `qa-login` identities,
creates only fixtures its own cleanup removes, and never prints a cookie, token or email address.

`node .claude/skills/verify-qa/scripts/my-tasks-drive.mjs <folder> --base http://127.0.0.1:3100 --state <storageState.json>`
loads `/my-tasks`, asserts the title and list shell and the absent board-tab row, and saves a screenshot.
It prints `my-tasks ok`; `--break title` must print `negative control ok`. Loopback only.

## Gotchas

- Controls nobody asked for showing up on top of the table, like the
  "Quick add a task" bar removed in
  [HTPR-6570](https://app.hypertask.ai/detail/project-15/6570). The page text
  contains no "quick add" string.
- Ctrl+E not archiving the focused row
  ([HTPR-6445](https://app.hypertask.ai/detail/project-15/6445)).
- The board tab row still showing (the flag is retired and always on), or Scope and Group: Board failing to reach a board.
- The old priority filter button appearing on My Tasks. That button stays hidden.

Phone bulk selection keeps its hidden checkbox grid slot, so ticket IDs and
titles stay in separate columns. Scroll to the final task and confirm it
clears the floating Back button. Controls sit together below the heading;
desktop placement stays unchanged. Check all four themes at 390x844.

Phone touch and shape (HTPR-10711): the floating Back button
(`src/components/Buttons/BackButton.tsx`) is at least 44px tall. The Switch
account initials avatar (`src/components/Common/UserAvatar.tsx`) stays round and
carries `data-testid="user-avatar"`, which the `mobile-design` audit accepts.

### What proof to collect

Screenshot `/my-tasks` signed in, desktop and phone width, with both
accounts when a flag is involved. For a removal, also search the page text
for the removed label (for example "Quick add") and record that it is
absent. For scheduled tasks, shoot `/scheduled` with the due-date groups.
For the board tab row, shoot My Tasks on desktop and phone and confirm the
row and the footer tabs are gone. For the priority filter, record that the old
priority button is absent and the rows are unchanged.

### Automated evidence

The old removal test for HTPR-6570 is gone from `tests/`, so nothing checks that
source absence any more. Closest coverage is
`npm run test:file -- tests/my-tasks-priority-filter-component.test.cjs tests/global-shortcut-routes.test.cjs`,
which exercises board URL restoration, Tab bursts, full-width rendering and
global C shortcut eligibility. Layout and keyboard behavior still need live
proof.

### Cleanup

Nothing to clean up for a look-only check. Hard-delete any task you created.

### Settings button accessible name

With `htpr-10616-sidebar-account-avatar` on, the rail shows the account avatar
instead of this gear; see `sidebar-account-avatar` in [login.md](login.md).

With `htpr-8146-settings-name` on, the desktop rail gear is named Settings
without hovering. From My Tasks, Inbox and a board, locate
`[data-testid="app-shell-settings"]`, inspect its accessible name, click it,
and confirm Settings opens. Reload and repeat with the rail expanded.
The button's size, position and tooltip must stay unchanged. Flag Off
restores the original unnamed button. On phones, check the existing
Settings top-bar button remains named and opens Settings.

- My Tasks bulk selection state: `src/lib/contexts/MyTasks/BulkSelectionContext.tsx`.
