# Settings: account

## Sub-features

- `profile-settings` Settings: account surface.
- `device-push-token` Enabling notifications on a device asks for browser permission and registers its push token through `src/hooks/General/useFcmToken.tsx`. Without a token, the notifications sidebar shows a link for blocked notifications.

## How to get to it (user POV)

Profile tab sections: General, Appearance, Calendar (`src/components/Modals/Settings/CalendarSection.tsx`), Inbox, Task page, Card settings, Notifications, AI usage, Accounts (`src/components/Modals/Settings/settingsNavigation.ts:106-128`, `src/components/Modals/Settings/SettingsScrollPicker.tsx`, `src/components/Modals/Settings/SettingsTeamPicker.tsx`, `src/components/Modals/Settings/NotificationMatrix.tsx`). Paths like `/settings/general` render through `src/app/settings/[[...section]]/page.tsx`, which verifies the signed session through `requireServerCookieUser` before rendering (`src/app/settings`). `src/proxy.ts` sends signed-out dotted paths such as `/settings/a.b` to `/login`. The right sidebar has its own mention notification choice (`MentionNotificationsSidebar.tsx` in the `Notifications Sidebar` folder of `src/components/sidebars/RightSidebar/`).

## Driving it with agent-browser

`agent-browser` or `ht-verify`, headless, `https://app.hypertask.ai/...?realtime=on`, QA state `~/.config/hypertask-videos/storageState-qa.json`.

Open `/settings/general`, `/settings/appearance`, and `/settings/notifications` as QA 985. Each section renders its heading and primary controls without saving changes. Themes and notification toggles have dedicated areas (`themes.md`); here prove the sections open.

### Hands-free drive on production

```bash
node .claude/skills/verify-qa/scripts/feature-map-drive.mjs settings-account --dir /tmp/feature-map-drive
```

Prints `PASS` or `FAIL` per step, writes `result.json` and screenshots into `--dir`, and ends with
`settings-account ok`. It refuses any base except `https://app.hypertask.ai`, uses the `qa-login` identities,
creates only fixtures its own cleanup removes, and never prints a cookie, token or email address.

## Gotchas

Team tab sections live under pricing or team pages except profile-only items. Do not Add account (creates real users).

Narrow windows (HTPR-9892): `SettingsShell.tsx` and `SettingsNavGroups.tsx` lay out by width in CSS (`flex-col md:flex-row`, `w-full md:w-[250px]`, `md:hidden` scope tabs, `max-md:py-3` items). A desktop browser at 390x844 must paint the full-width list with scope tabs on first paint, and picking an item still opens `/settings/<section>` with the back button.

### What proof to collect

Screenshot the primary heading and one representative control at 1440x900 and 390x844 when the layout differs. Save the URL, account, and flag mode when a flag gates the control.

### Cleanup

Archive or delete only fixtures this check created. Leave production boards unchanged on read-only passes.
