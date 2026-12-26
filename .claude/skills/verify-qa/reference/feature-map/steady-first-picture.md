# Bars and buttons in the first picture

## Sub-features

- `phone-bars-from-first-picture` Phone only (390x844). Every page with the phone shell draws its top bar and bottom tabs with the first picture (`src/components/Global/MobileTopBar.tsx`, `src/components/Global/MobileTopBarActions.tsx`, `src/components/Global/FirstScreenMobileChrome.tsx`, `src/components/Global/MobileTabBar.tsx`). Only the profile picture arrives later, in space that is already there. The five tabs have a fixed width each.
- `phone-bar-names` The top bar never names a place the reader is not in. Pages without a name in the bar show none; they never say Board first. On a ticket the bar (`src/components/Global/MobileBoardViewPicker.tsx`) keeps the board's name, also when the ticket does not know the board's saved views.
- `phone-bottom-space` The page keeps 65px plus the phone's safe area free for the bottom tabs, the tabs' real height (`src/components/AI_CHAT/AI_Chat_Closed_Layout.tsx`).
- `board-controls-from-first-picture` A reload of a board or the inbox draws the desktop shortcut bar and the phone's Ask AI and Create task buttons with the first picture (`src/components/ProviderGlobal/GloablProviders.tsx`, `src/hooks/General/useGlobalPathCheck.ts`, `src/lib/boardStartup/mobileControls.ts`).
- `open-chat-keeps-its-space` A desktop reload with the side chat left open draws the page at its final width at once, on boards, tickets, My Tasks, Inbox and Calendar. The empty column has the chat's background until the chat fills it. A closed chat leaves no gap and phones are unchanged. `src/lib/ticketSidebarBoot.ts` holds the space before the app starts, `src/hooks/General/useAiChatAutoOpen.ts` and `src/components/ProviderGlobal/GloablProviders.tsx` hold it until the chat is back, and `src/components/AI_CHAT/AI_Chat_Closed_Layout.tsx` draws the column. Check: open the chat, reload, and record the width of `[data-ai-workspace]` in every frame.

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
ten desktop loads of the board. Local regression: `tests/htpr-10733-late-buttons.test.cjs`.

### Cleanup

Nothing to clean. The check only reads.
