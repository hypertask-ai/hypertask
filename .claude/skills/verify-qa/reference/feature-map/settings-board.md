# Settings: board

## Sub-features

- `board-settings-sections` Settings: board surface.

## How to get to it (user POV)

Board tab: only the six `BOARD_SECTIONS` (`board-general`, `board-ai`, `board-skills`, `board-files`, `board-members`, `board-agents`) redirect to `/settings/<section>` (`src/app/settings/board/[[...section]]/page.tsx:18-27`); any other `/settings/board/<section>` redirects to `/settings/board-general`. The top-level `/settings/board-task-templates` redirects in the client to `/settings/board-ai`.

## Driving it with agent-browser

`agent-browser` or `ht-verify`, headless, `https://app.hypertask.ai/...?realtime=on`, QA state `~/.config/hypertask-videos/storageState-qa.json`.

With QA Sandbox selected, open `/settings/board-general`, `/settings/board-ai`, and `/settings/board-members`. Confirm the board picker, section headings, and that `/settings/board` lands on board general (`boards-and-views.md`).

### Hands-free drive on production

```bash
node .claude/skills/verify-qa/scripts/feature-map-drive.mjs settings-board --dir /tmp/feature-map-drive
```

Prints `PASS` or `FAIL` per step, writes `result.json` and screenshots into `--dir`, and ends with
`settings-board ok`. It refuses any base except `https://app.hypertask.ai`, uses the `qa-login` identities,
creates only fixtures its own cleanup removes, and never prints a cookie, token or email address.

## Gotchas

- The board Memory section is `src/components/Modals/Settings/BoardMemorySection.tsx`; it reads nothing until a board is selected.

`/settings/board/skills` is not the skills editor URL; use `/settings/board-skills` (`board-skills.md`). Board staleness and stale nudge settings save through `src/app/api/projects/staleness/route.ts`.

### What proof to collect

Screenshot the primary heading and one representative control at 1440x900 and 390x844 when the layout differs. Save the URL, account, and flag mode when a flag gates the control.

### Cleanup

Archive or delete only fixtures this check created. Leave production boards unchanged on read-only passes.
