# Agents directory

## Sub-features

- `agents-register` Agents directory surface.
- `agents-chat` Agents directory surface.
- `wiki-agents` Agents directory surface.
- `layout-stability` `/agents` holds the subtitle line and shows a filter-bar and card skeleton while agents load, and the MCP client eval panel (`src/app/agents/AgentsRegister.tsx`) waits for the agents list so it never shows above it. Counts use even-width digits.

## How to get to it (user POV)

`/agents` register and list agents (`src/app/agents`, `src/app/agents/page.tsx`). `/agents/chat` and `/agents/<agentId>` are chat surfaces (`agent-chat-roster.md`) and verify the signed session through `requireServerCookieUser` before rendering (`src/app/agents/chat/page.tsx`, `src/app/agents/[agentId]/page.tsx`). `src/proxy.ts` sends signed-out dotted paths such as `/agents/a.b` to `/login`. `/wiki/agents` is Universal agent onboarding (`agents-board-access.md`).

## Driving it with agent-browser

`agent-browser` or `ht-verify`, headless, `https://app.hypertask.ai/...?realtime=on`, QA state `~/.config/hypertask-videos/storageState-qa.json`.

Open `/agents` and confirm **Agents** renders. Open `/wiki/agents` and confirm heading **Universal agent onboarding**. Open `/agents/chat` and confirm the roster (`agent-chat-roster` overlap is intentional).

`node .claude/skills/verify-qa/scripts/agents-directory-drive.mjs <folder> --base http://127.0.0.1:3100 --state <storageState.json>`
opens `/agents`, asserts the heading and settled list, and saves a screenshot. It prints `agents-directory ok`;
`--break heading` must print `negative control ok`. Loopback only.

## Gotchas

Do not create or revoke agents unless using throwaway fixtures from `agents-board-access.md`.

### What proof to collect

Screenshot the primary heading and one representative control at 1440x900 and 390x844 when the layout differs. Save the URL, account, and flag mode when a flag gates the control.

### Cleanup

Archive or delete only fixtures this check created. Leave production boards unchanged on read-only passes.
