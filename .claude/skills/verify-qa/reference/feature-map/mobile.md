# Mobile

## Sub-features

- `phone-zoom` Phone zoom.
- `reduced-motion-and-desktop-zoom` With the OS reduce-motion setting on, Kanban, Inbox, Ticket and Search stop sliding and scaling: `src/styles/globals.scss` collapses animation and transition durations, delays and smooth scroll. Desktop viewport metadata in `src/app/layout.tsx` allows 5x zoom (`maximum-scale=5, user-scalable=yes`), so desktop no longer stops at 120%. Root client error reporting and fallback error boundary live in `src/components/ErrorBoundary/` (`src/components/ErrorBoundary/ClientErrorReporter.tsx`, `src/components/ErrorBoundary/RootErrorBoundary.tsx`).
- `phone-chat-delete` Each personal chat row in the phone history list has a trash button labeled Delete chat. It asks "Delete this chat?" before it deletes. Agent rows do not get the button.
- `phone-new-task-layout` The phone new-task sheet starts below the status bar, and the attach and dictate bar stays at the bottom of the description card, above the keyboard. Desktop is unchanged.
- `phone-mic-first-fields` The phone New Task composer (`src/components/Modals/commands/HTC/ComposeTaskWriter.tsx`) and the New Task title field (`src/components/Modals/CreateTaskGloballyModal/TaskTitleModal.tsx`) keep the big filled mic at the right and show Send or Confirm beside it once text is entered. Desktop is unchanged.
- `phone-fab-dock-fallback` Create task and Ask AI on board, calendar, inbox and other routes with a bottom bar start above the bottom tab bar (`src/components/Global/MobileFloatingActionButton.tsx`). They use at least the 65px tab bar height from `src/components/Global/mobileDockHeight.ts`, even when a dockless route left the dock height at 0px or the inbox bar has not loaded yet. On a slow inbox load both buttons must hold one position from first paint.
- `phone-menu-with-board` Phone only (390x844). The bottom menu, the round buttons and the top bar follow the page on screen (`useShownPath`), so they come and go in the same picture as a board or a ticket, before the router reports the new address (`src/components/Global/MobileTabBar.tsx`, `src/components/Global/MobileTopBar.tsx`, `src/components/ProviderGlobal/GloablProviders.tsx`; the menu and round buttons are loaded from `src/lib/providers/globalProviderIslands.ts`). Proof: film a Back from a ticket to a board. Test: `tests/htpr-10968-phone-menu-with-board.test.cjs`.
- `phone-ticket-bar-with-ticket` Phone only (390x844), with `htpr-10911-phone-ticket-page` on. A ticket opened from a board card or the inbox shows its Back bar in the same picture as the ticket. The board's own bar (`src/components/Global/FirstScreenMobileChrome.tsx`) leaves and the shared one (`src/components/ProviderGlobal/GloablProviders.tsx`) takes over at once (`src/hooks/General/useTicketBarShown.ts`), reusing the bar code the board already loaded (`src/components/Global/ReadyMobileTopBar.tsx`). Proof: tap a card and log every frame; the ticket is never on screen without Back. Test: `tests/htpr-10984-late-back-bar.test.cjs`.
- `phone-press-feedback` Phone only. Holding a button in the top bar (`src/components/Global/MobileTopBar.tsx`, `src/components/Global/MobileTopBarActions.tsx`), the bottom bar (`src/components/Global/MobileTabBar.tsx`), the inbox bar (`src/components/notifications/MobileInboxSplitDock.tsx`) or a round floating button (`src/components/Global/MobileFloatingActionButton.tsx`) shrinks it to 95% and dims it to 70% within 150ms, and it returns on release. Its position never changes. With reduce motion on it only dims.
- `phone-ticket-thumb-buttons` With `htpr-10923-thumb-buttons` on (Owner + QA), a full phone ticket has one 44px icon row under the comment box: Ask AI (speech bubble), Commands, New task, Share, Archive (`src/components/PageComponents/TaskDetail/PhoneTicket/PhoneTicketActions.tsx`); an inbox ticket adds Snooze and Remove notification in the same row. The row hides while you type. The title starts beside Back and no ticket code shows; the bar (`src/components/Global/PhoneTicketTopBar.tsx`) stays see-through until the title has scrolled away, then shows it. The page marks itself `data-phone-ticket-text`, and `src/styles/phoneTicketText.css` then sets bigger text: title 20 (also on iPhone, where the no-zoom rule holds other text fields at 16), body 16, small text 14, chips 13. A grey pen replaces the word ai (`src/components/Common/WriteWithAiMark.tsx`). The two floating buttons are gone from that page. While the AI chat is open, the comment box sits behind it for everyone, so the chat text field stays free. Proof at 390px with QA 985: open `/detail/project-15/<number>`, press each icon, type a comment and see the row leave and return, scroll until the title shows in the bar, and see nothing move while the page opens, both with and without an inbox item. QA 2343 keeps the floating buttons; the inbox swipe screen, the shared ticket and desktop are unchanged. Test: `tests/htpr-10923-thumb-buttons.test.cjs`.
- `phone-ticket-page` With `htpr-10911-phone-ticket-page` on (Owner + QA), a full phone ticket keeps a 48px top bar at every scroll position: Back, ticket ID (the title once it has scrolled away; a tap returns to the top), Commands, Share, Archive, unless `htpr-10923-thumb-buttons` moves them under the comment box (`src/components/Global/PhoneTicketTopBar.tsx`, filled by `src/components/PageComponents/TaskDetail/PhoneTicket/PhoneTicketBar.tsx`). The full title scrolls away. One 44px row holds Status, Board, Priority and All details, which opens every field (`src/components/PageComponents/TaskDetail/PhoneTicket/PhoneTicketFields.tsx`, placed by `src/components/PageComponents/TaskDetail/PhoneTicket/PhoneTicketInfo.tsx`); a real summary adds a Summary chip that opens the sheet in `src/components/Modals/Sheets/SummarySheet.tsx`, an empty one shows nothing. The Jump to top button is gone there. Proof at 390px with QA 985: open a ticket with a five-line title from a board card, a direct link and the inbox; the text starts within 250px, nothing moves while it opens, Back returns to where you came from. QA 2343 keeps the old page; the inbox swipe screen, the shared ticket and desktop are unchanged.
- `phone-profile-switcher` Phone only (390x844); desktop uses the sidebar account menu. The profile picture at the right of the phone top bar (`MobileTopBarActions`, after Commands) is a button labeled Switch account. Tapping it opens the Switch account dialog with every signed-in account and Add account. Settings stays under Commands and the side menu avatar. With `htpr-10911-phone-ticket-page` on, a phone ticket's bar has no profile picture.
- `phone-chat-fullscreen` Phone AI chat opens as a full-screen dialog, and the board picker is one small chip in the header. Desktop stays the sidebar.
- `narrow-desktop-shell` Narrow desktop windows below 768px match the phone shell from first paint through responsive media-query insets (`max-md:`) instead of waiting for hydration: `src/hooks/General/usePageLoadReservations.ts` and `src/components/AI_CHAT/AI_Chat_Closed_Layout.tsx` reserve the phone top-bar and bottom-dock insets below 768px on authenticated app routes, `src/components/PageComponents/Kanban/HeaderComponents/AppShellRail.tsx` hides the desktop rail below 768px while `src/components/PageComponents/Calendar/index.tsx`, `src/app/[...boardURL]`, `src/app/agents`, `src/app/all-tasks`, `src/app/archived`, `src/app/detail`, `src/app/inbox`, `src/app/my-tasks`, `src/app/page`, `src/app/pages`, `src/app/report`, `src/app/search`, `src/app/starred`, and `src/app/time` apply rail padding only at `md:` and up, and `src/components/Modals/Settings/SettingsShell.tsx` plus `src/components/Modals/Settings/SettingsNavGroups.tsx` switch narrow settings layout with `md:`/`max-md:` classes.

## How to get to it (user POV)

Any route at a phone viewport. Not a separate app; same routes, same code,
different layout below the responsive breakpoint.

## Driving it with agent-browser

Real 390x844 phone-viewport screenshot, never a resized desktop window:
```
.claude/skills/verify-on-phone/scripts/phone-shot.sh https://app.hypertask.ai/<path> <out.png>
```
**Set the phone user agent before the first navigation.** The server decides
"mobile" from the `user-agent` request header (`isMobileDevice` in
`src/utils/serverActions.ts`), so a Playwright context created at 1440x900 and
resized to 390x844 still gets the desktop viewport
(`maximum-scale=5, user-scalable=yes`), no
`data-phone-new-task-sheet`, and the desktop chat. Create the context at
390x844 with an iPhone user agent, or pass `--viewport 390x844` to `ht-verify
shot`, which sets both. Check `navigator.userAgent` in the page before trusting
any mobile-only attribute.

With the phone user agent the checks that held on 2026-11-20 were:
`<meta name="viewport">` = `maximum-scale=5, user-scalable=yes` (phone zoom
is permanent since Bulk Sweep 26); `#createTaskModal[data-phone-new-task-sheet="on"]`
and `[data-phone-new-task-card="on"]` on `/new?id=<board>`; `#body`
`padding-top: 28px`; and on the board, **Ask AI** opening a dialog labelled
`AI Chat` with `data-ai-chat-phone-fullscreen`, no model label and no
"Context:" text.

`e2e/smoke/journeys.spec.ts` tests tagged `@mobile` (`open-board`,
`open-task`, `create-task`, `reply-inbox`, `ai-chat`, `switch-boards`,
`switch-column`) exercise the same shape, but only when
`HT_QA_JOURNEYS=1`. `prod-health.yml` runs `--project Desktop --project Mobile`, whose
test match covers `prod`, `layout-lock`, `agent-sidebar-chats` and
`github-connect` specs, so those are not the `@mobile` journeys. Reading the
`@mobile` test bodies is still the fastest way to see what "normal" looks
like, just don't assume they ran automatically. For the session's own proof,
shoot production with `phone-shot.sh` and `--state`.
`e2e/smoke/mobile-design.spec.ts` audits all 16 screens across Porcelain, Graphite, AMOLED and Dia against `e2e/smoke/__snapshots__/mobile-design.baseline.json` (`MOBILE_DESIGN_STRICT=1` for zero debt). Board, table and task-detail screens walk the read-only "Midscene nightly QA fixture" board and "Midscene persistent browser target" ticket (`SMOKE_BOARD_PATH`, `SMOKE_TASK_PATH`), never the live QA sandbox. A violation identity is one structural element, so neither a row repeated by data nor a group of identical controls that rotate their text is a new defect. `.github/workflows/mobile-verify.yml` runs both projects after each production push, and its manual `mode: refresh` dispatch regenerates the committed baseline from that fixture board, and `mode: dry-run` runs the suites without a release verdict; `.github/scripts/feature-map-live-daily.mjs` runs `mobile-journeys` daily.
Every phone screen must hold six rules at 390x844 touch: tap targets >= 44x44 (avatars and status dots exempt), inputs >= 16px, corners 0/2/4px, no horizontal overflow or unellipsized clipping, no purple outside AI, and a standard right-bound mic on every text field.
Readiness landmarks: `board-kanban` `.kanban-column-title`, `board-table` `.table-view-header`, `calendar` `.mobile-calendar`, `my-tasks` `[data-testid="my-tasks-list"]`, `search` `#search-input`, `inbox` `[data-testid="inbox-panel"]`, `task-detail` `#title-input`, `ai-chat-sheet`/`ai-chat-full` `#ai-chat-tiptap-editor`, `commands-search` `#htc-mobile-search`, `commands-new-task` `[aria-label="Describe the task"]`, `new-task-modal` `#createTaskModal`, `board-switcher`/`view-switcher` `#mobile-board-option-<id>`/`#mobile-board-view-picker`, `settings-menu`/`settings-general` `#settings-display-name`.

For the New Task title, open a sandbox board at 390x844, press `C`, tap the title field (always directly visible; `htpr-6556-mobile-description-first` retired OFF), type and save. Check the textarea itself
has height >=24px and `elementFromPoint` at its centre hits it; the
`htpr-6556-mobile-description-first` is retired OFF; the expander was removed. Repeat on desktop to check
the unchanged desktop path (https://app.hypertask.ai/detail/project-15/6970).

For description-only New Task creation (`/new?id=<private QA board>`), leave the
title empty, enter a description, and save. The `/api/ai/task-writer` request
carries `requestKind: "auto-title"` (`htpr-8031-auto-title` retired in Bulk
Sweep 20; always on); a title-only reply is valid, but a full task draft still
needs a description. Check the saved
title and original description after reload on iPhone-sized, Android-sized and
desktop viewports. Repeat with a manual title and confirm it stays unchanged.
Intercept only the title request with a 503 in a separate browser context to
prove saving uses the first 80 description characters and shows the fallback
notice. This injected failure proves recovery, not live provider health. Never
change shared provider settings. Delete only this run's QA fixtures.

### Delete a chat on the phone

At 390x844, open AI chat and open the chat history list. A personal row has an icon button with
`aria-label="Delete chat"` (not visible row text).
Tap it. The browser asks "Delete this chat?". Confirm, and that chat
leaves the list. Cancel, and it stays. An agent chat row has no trash
button. Desktop delete is the same confirm and the same delete action.

### New task sheet on the phone

Open `/new?id=<board id>` at 390x844 with an iPhone user agent.
`#createTaskModal` has
`data-phone-new-task-sheet="on"`. `#body` padding-top is the safe area, and at
least 28px, so the sheet starts below the status bar. The description card has
`data-phone-new-task-card="on"`. The description text stays inside that card on a
tall screen and scrolls there.
The bar
inside `.attachment-upload-container` (Attach files, and dictate) sits
at the bottom of that card. Open the keyboard. The modal gets
`data-phone-new-task-keyboard="on"` and its bottom edge is the keyboard
inset, so the bar sits above the keyboard. `data-phone-new-task-short="on"`
also appears whenever the keyboard is open, at any height. At desktop width, or
with a desktop user agent, the sheet attributes are absent and the sheet is
full screen.

### Profile picture on the phone

Code: `src/components/Global/MobileTopBarActions.tsx`. This is a phone-only
control: the phone top bar is `md:hidden`, so check it at 390x844 with a phone
user agent. Desktop shows no top bar avatar; there the account switcher opens
from the email button in the left sidebar account menu. Plan the phone viewport
with the steps below and the desktop viewport with the sidebar account menu,
never the top bar.

At 390x844, open `/inbox` or `/project?id=1`. The last top bar button, after
Commands, is the profile avatar with `aria-label="Switch account"`. Tap it. The
Switch account dialog opens with every signed-in account and Add account, and
Settings does not open.

Check it before **Ask AI**, or in its own page load. Full-screen phone chat covers
the whole top bar, so Switch account cannot be tapped while the chat is open.

### Full-screen phone chat

At 390x844 with an iPhone user agent, open AI chat
from a board with **Ask AI**. The chat is a dialog labeled AI Chat with
`data-ai-chat-phone-fullscreen`, and it has no sheet handle. The header
is one row. The board picker is one small chip in that header, with no
"Context:" label. The model line under the
title (`data-ai-chat-mobile-model-label`) is gone. On `/chat` the
screen is still full screen, and that header chip is not added. Desktop
stays the sidebar.

## Gotchas

- The phone New Task composer logs `[ComposeTaskWriter] Could not preload the embedded task detail` when that preload fails. Task creation continues.

Known failing on production, tracked in [HTPR-9582](https://app.hypertask.ai/detail/project-15/9582).

Mobile-only layout and interaction bugs desktop testing never catches, most
recently: mobile Task Writer direct save locking up and new-task layout
([HTPR-6564](https://app.hypertask.ai/detail/project-15/6564), two rounds), mobile Agent Chat chrome and composer showing on
the wrong path ([HTPR-6476](https://app.hypertask.ai/detail/project-15/6476), two rounds), mobile creator focus
initialization order ([HTPR-6556](https://app.hypertask.ai/detail/project-15/6556)), mobile Agent Chat layout/mic/reply style
([HTPR-6407](https://app.hypertask.ai/detail/project-15/6407)), and the shortcut nudge not showing on mobile task pages
([HTPR-5906](https://app.hypertask.ai/detail/project-15/5906)). This area has a long tail of past mobile-only fixes; grep
`git log --oneline | grep -i 'BUGFIX.*mobile'` for the full list if a ticket
needs older context.

### What proof to collect

The real phone-width screenshot itself is the proof; a desktop-width
screenshot is not evidence for a mobile ticket, full stop (this cost a real
regression once, see `verify-hypertask/SKILL.md`). Reload after any state
change and reshoot to confirm it held at that viewport.

### Cleanup

Same as whichever underlying area you were testing (task, comment, board);
mobile isn't a separate data surface.

### Phone zoom

Phone zoom is permanent (flag retired in Bulk Sweep 26). Inspect the server viewport on a phone:
`user-scalable=yes`, `maximum-scale=5`. Pinch to at least 200% on My Tasks,
Inbox rows and task comments. Swipe rows (`src/components/Modals/SwipeUnread/SwipeUnread.tsx`) must keep vertical scrolling and
pinch zoom. Text inputs, textareas and editable composers must compute to at
least 16px; focusing them from 100% must not enlarge the visual viewport.
Capture phone screenshots before/after pinching and after focus. Check the
unchanged desktop viewport separately. Browser
emulation proves Chromium behavior; record physical iPhone Safari as
unreachable unless a real device is available.

### Reduced motion and desktop zoom

Desktop viewport. The page must carry `maximum-scale=5` and `user-scalable=yes`.
A `maximum-scale=1.2` is the old cap and a FAIL.

```bash
H=.claude/skills/verify-hypertask/bin/ht-verify
$H session start --base https://app.hypertask.ai --viewport 1440x900
$H open /my-tasks
$H probe 'meta[name="viewport"]' --attr content
```

For reduce motion, Chromium takes the preference per browser context: launch
it with Playwright's `reducedMotion: "reduce"`, or turn on "Emulate CSS
prefers-reduced-motion: reduce" in DevTools. Then open a board, `/inbox`, a
ticket and `/search`, hold `j` on the inbox, and open Ctrl+J. Rows and cards
must switch with no slide or scale, and the command menu highlight must change
colour only. `getComputedStyle(row).transitionDuration` reads `0.01ms` (`1e-05s`) under
the preference and the normal duration without it.

The static half is `tests/htpr-9887-reduced-motion-zoom-cap.test.cjs`. It
compiles `src/styles/globals.scss` and reads the reduced-motion block, and it
checks the desktop `generateViewport` result in `src/app/layout.tsx`.
