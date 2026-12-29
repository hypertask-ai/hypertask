# Calendar

## Sub-features

- `calendar-route` Calendar surface.
- `calendar-loading-shell` Calendar surface.
- `phone-calendar-opens-on-today` Phone only. The calendar (`src/components/PageComponents/Calendar/MobileCalendar.tsx`) opens with today selected in the week row on every day. With weekends hidden, only the week that holds today shows Saturday and Sunday, and only when today is one of them; every other week shows five days. Desktop keeps weekends hidden. To check a weekend on a weekday, set the browser clock to a Saturday before loading. The rule is `getVisibleWeekDays` in `src/utils/helperFunctions/calendar.functions.ts`, used by `src/hooks/Calendar/useCalendarTasks.ts` and `src/hooks/Calendar/useCalendarFocus.ts`. A task row's lightning button opens the menu for that task, not the last selected one (`tests/htpr-10993-card-button.test.cjs`). `AgendaRow` in the same file also draws phone My Tasks cards; only My Tasks passes `sentCardParts`, so the calendar keeps reading the card details itself.

## How to get to it (user POV)

`https://app.hypertask.ai/calendar`, or the rail **Go to calendar**, or `g` then `c` (`src/components/PageComponents/Kanban/HeaderComponents/AppShellRail.tsx`). Signed-out visits redirect to sign-in. The left rail Settings accessible-name switch (`htpr-8146-settings-name`) is retired; live calendar rail load verified 2026-12-04.

## Driving it with agent-browser

`agent-browser` or `ht-verify`, headless, `https://app.hypertask.ai/...?realtime=on`, QA state `~/.config/hypertask-videos/storageState-qa.json`.

Open `/calendar` with QA 985. Wait for the calendar grid or the muted **Loading calendar…** shell; `CalendarLoadingShell` always renders while the page loads (`src/app/calendar/page.tsx`, `htpr-7397-calendar-loading-shell` retired ON). Confirm the app rail stays visible during hydration. Do not drag events unless the ticket requires a write check.

## Gotchas

Calendar is its own route, not a board view switch (`boards-and-views.md`). Hydration mismatches show React errors #418/#423/#425. Timezone bugs remount the whole page.

### What proof to collect

Screenshot the primary heading and one representative control at 1440x900 and 390x844 when the layout differs. Save the URL, account, and flag mode when a flag gates the control.

### Cleanup

Archive or delete only fixtures this check created. Leave production boards unchanged on read-only passes.

- Context state: `src/lib/contexts/Calendar/calendar.context.tsx`.
