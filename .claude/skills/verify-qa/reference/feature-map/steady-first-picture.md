# Bars and buttons in the first picture

## Sub-features

- `phone-bars-from-first-picture` Phone only (390x844). Every page with the phone shell draws its top bar and bottom tabs with the first picture (`src/components/Global/MobileTopBar.tsx`, `src/components/Global/MobileTopBarActions.tsx`, `src/components/Global/FirstScreenMobileChrome.tsx`, `src/components/Global/ReadyMobileTopBar.tsx`, `src/components/Global/MobileTabBar.tsx`). Only the profile picture arrives later, in space that is already there. The five tabs have a fixed width each. With `htpr-10923-thumb-buttons` on, the bar of a phone ticket starts with Back alone.
- `phone-bar-names` The top bar never names a place the reader is not in. Pages without a name in the bar show none; they never say Board first. On a ticket the bar (`src/components/Global/MobileBoardViewPicker.tsx`) keeps the board's name, also when the ticket does not know the board's saved views. With `htpr-10911-phone-ticket-page` on, a phone ticket's bar shows the ticket ID instead, and Back is there with the first picture.
- `phone-bottom-space` The page keeps 65px plus the phone's safe area free for the bottom tabs, the tabs' real height (`src/components/AI_CHAT/AI_Chat_Closed_Layout.tsx`).
- `board-controls-from-first-picture` A reload of a board or the inbox draws the desktop shortcut bar and the phone's Ask AI and Create task buttons with the first picture (`src/components/ProviderGlobal/GloablProviders.tsx`, `src/lib/providers/globalProviderIslands.ts`, `src/hooks/General/useGlobalPathCheck.ts`, `src/lib/boardStartup/mobileControls.ts`).
- `ticket-bar-and-name-from-first-picture` Desktop. A ticket opened from a link has the shortcut bar and the real Waiting on name in its first picture (`src/hooks/General/useGlobalPathCheck.ts`, `src/utils/controllers/taskDetail/load.ts`, `src/components/PageComponents/TaskDetail/TaskInfoColumn/TaskInfo.tsx`). It never says Unknown user first. Priority and size are there too, not sent as late parts of the page. Regression: `tests/htpr-10979-bar-and-name-in-first-picture.test.cjs`, `tests/htpr-7868-empty-field-labels.test.cjs`.
- `open-sidebar-keeps-width` Desktop. With the left sidebar expanded, a page opens with the sidebar at 130px and stays there. The page never slides to the narrow width and back (`src/components/PageComponents/Kanban/HeaderComponents/AppShellRail.tsx`, `src/app/layout.tsx`).
- `columns-final-height` Desktop, 1024px and wider. Board columns have their final height with the first cards. The styles know the shortcut bar's 29px before the bar measures itself (`src/styles/globals.scss`). Without the bar the columns use the full height.
- `ticket-card-complete-from-inbox` Click a ticket in the inbox. The first picture of its details card already shows the project name, the assignee names and, on a board with time tracking, the Time row. No row in the card moves when the full page arrives. A private agent of someone else never shows.

## How to get to it (user POV)

Reload any signed-in page: `/project?id={id}`, `/my-tasks`, `/search`, `/calendar` or a ticket.

## Driving it with agent-browser

Record the first frames of a reload, not only the loaded page. On phone, both bars are there with the
content; a ticket has no bottom tabs. On desktop, the shortcut bar is there with the first board cards.
Nothing in the page moves when the page goes live.

## Gotchas

- The calendar tab shows the reader's own day. The server may draw its own day first; the page corrects it once it is live.
- Someone who closed the shortcut bar must not see it again.
- `src/components/Global/MobileTopBar.tsx` loads the board name and views after the page is live. Drawing them on the server without their data shows the wrong name.

### What proof to collect

Frame times of the bars and the content for ten phone loads of `/my-tasks` and `/project?id={id}`, and
ten desktop loads of the board, with the height of `#sectionsContainer`. Local regression:
`tests/htpr-10733-late-buttons.test.cjs` and `tests/htpr-10733-first-heights.test.cjs`.

### Cleanup

Nothing to clean. The check only reads.
