# Time tracking

## Sub-features

- `time-reports` Time tracking surface.
- `timers-on-tasks` Time tracking surface.

## How to get to it (user POV)

`https://app.hypertask.ai/time` lists Time reports for teams, boards, users, and date ranges (`src/app/time/page.tsx`, screen `src/app/time/TimeComp.tsx`, scope and form field labels `src/app/time/ScopeField.tsx`, time entry row `src/app/time/TimeEntryRow.tsx`, row edit form and buttons `src/app/time/TimeEntryActions.tsx`, pure logic `src/app/time/timeReportHelpers.ts`). Timers also start from a ticket (`task-detail-and-description.md`).

## Driving it with agent-browser

`agent-browser` or `ht-verify`, headless, `https://app.hypertask.ai/...?realtime=on`, QA state `~/.config/hypertask-videos/storageState-qa.json`.

Open `/time` signed in. Confirm heading **Time reports**, scope controls, and export. With no running timer, the empty state is not a failure. Optionally open a sandbox ticket, start a timer, return to `/time`, and confirm Pause or Resume without stopping the timer unless you will clean up.

### Hands-free drive on production

```bash
node .claude/skills/verify-qa/scripts/feature-map-drive.mjs time-tracking --dir /tmp/feature-map-drive
```

Prints `PASS` or `FAIL` per step, writes `result.json` and screenshots into `--dir`, and ends with
`time-tracking ok`. It refuses any base except `https://app.hypertask.ai`, uses the `qa-login` identities,
creates only fixtures its own cleanup removes, and never prints a cookie, token or email address.

## Gotchas

`/time` should not jump while it loads: the side rail and its padding are there on first paint, and the **User** filter does not appear, vanish and reappear as the URL fills in `team`, `from`, `to` and `group`. Check on a slow network with cache off at 1440x900 and 390x844.

Do not confuse `/time` with the agent-run log on `/logs`. Running timers survive reload; pause or stop fixtures you start.

### What proof to collect

Screenshot the primary heading and one representative control at 1440x900 and 390x844 when the layout differs. Save the URL, account, and flag mode when a flag gates the control.

### Cleanup

Archive or delete only fixtures this check created. Leave production boards unchanged on read-only passes.
