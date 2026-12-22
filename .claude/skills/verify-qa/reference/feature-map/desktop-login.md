# Desktop human CLI login

## Sub-features

- `desktop-human-cli-login` Desktop human CLI login.
- `cli-auth` Open `/cli-auth`. A signed-out request is redirected by `src/proxy.ts` to `/login` with `returnTo` set to the CLI path before the page renders. After sign-in, `src/app/cli-auth/page.tsx` shows Authenticating HyperTask CLI while the session is still loading, then Allow and continue or Cancel. Allow calls `POST /api/cli/generate-code`. The callback URL and one-time code then expire in about 2 minutes. The screen shows Local port from the `port` query, and 3456 when that query is missing.
- `login-agent` Open `/login/agent`. A signed-out person is sent to `/login?returnTo=%2Flogin%2Fagent`. A signed-in person who is not an agent is sent to `/cli-auth?agent=1` when both `htpr-9277-boat-dev-model` and `htpr-7552-agent-code-signin` are on and device pairing is enabled. An agent, a CLI bearer, either flag off, or pairing that is disabled gets a not-found page.
- `agent-code-signin` With `htpr-7552-agent-code-signin` on, `/cli-auth?agent=1` shows Sign in an agent and Create a free board for your agent. Get a five-minute code calls `POST /api/cli/device/start`. The screen then shows the command `hypertask login --code` plus that code, and the MCP server `https://mcp.hypertask.ai/mcp`. After the code is issued, the page polls `POST /api/cli/device/status`. After the agent asks, Approve and connect calls `POST /api/cli/device/approve`, and Decline calls `POST /api/cli/device/deny`. Connected shows Your agent is connected. When the flow includes a board URL, the page links to that board. The agent can read and change that new board only.
- `headless-agent-login` With `htpr-9955-headless-agent-login` on, an agent with no browser calls `POST /api/cli/device/request` (no login) and prints the returned link `/cli-auth?request=<id>`. Signed out, `src/proxy.ts` keeps that path in `returnTo`. `src/app/cli-auth/page.tsx` shows Connect an agent, an editable Agent name, a Board button that opens the board picker (the person's boards plus Create a new board for this agent), Approve and Decline. They call `request-status`, `request-approve` and `request-deny` on `src/app/api/cli/device/[action]/route.ts`. Until Approve, the agent's `POST /api/cli/device/token` answers `authorization_pending`; after it, one token for the chosen board. Approved shows "Return to Hypertask". `AgentRequestApproval` renders no countdown. With the flag off, `/cli-auth?request=<id>` shows the plain CLI screen and the browser actions answer 403.
- `desktop-ai-chat-bearer` A human desktop CLI bearer can call `POST /api/ai/chat/stream`, `POST /api/ai/chat/cancel`, and `GET /api/ai-chat/all-sessions` for that person's own chats. Agent, management, and team-scoped bearers are refused. A bearer that is not a human CLI token is refused. A sidebar chat header is refused. Cookie chat access stays as it is.

## How to get to it (user POV)

The desktop pilot exchanges a sign-in code at `POST /api/cli/token-exchange`, then sends that human token in `Authorization: Bearer ...` to the same feature APIs as the web app. The cli-bearer cookie bridge (`desktopCliTokenUser.ts` and `requestUser.ts`) is always on.

Open `/cli-auth` from the terminal sign-in link. Open `/login/agent` to start an agent code. That page requires both `htpr-9277-boat-dev-model` and `htpr-7552-agent-code-signin` and continues at `/cli-auth?agent=1`. The human CLI bearer from this login can open that person's AI chats.

## Driving it with agent-browser

1. Doctor: confirm the merge SHA's successful Production deployment and QA 985 via cookie-authenticated `POST /api/app-shell/bootstrap`. Capture signed-in `/my-tasks` using the designated QA storage state.
2. Generate a code with the QA cookie at `POST /api/cli/generate-code`, exchange it without cookies, and retain the token in memory only. Never persist code, token, credential-bearing responses, HAR, trace or storage-state copies.
3. With bearer only, read creation defaults on QA Sandbox 7049. Create one uniquely named fixture through `POST /api/tasks/createGlobally` with those defaults, QA user 985 and board 7049. Read it again through the product API and confirm its board, title and author. No production board 15/4060 writes.
4. Exercise shared bootstrap, user profile, favorites, preferences and AI skills reads. Confirm the identity is QA 985 rather than a body/query actor. Exercise invalid-input POST validation for a legacy draft route and task creation; never modify another user's drafts.
5. Pair allowed Sandbox reads with a known foreign-board refusal, missing/invalid bearer refusals, and an existing runner agent token refusal on a newly supported human-only web route. Do not create or rotate agents for this test.
6. A production control that excludes plain account 2343 is **unreachable**: the desktop chat bearer and the cli-bearer bridge have no switch. Record that instead of switching a flag.
7. Local entry-point tests cover signed-cookie revocation, token revocation, expired/agent/scoped tokens, origin checks and foreign ownership without changing live credentials, permissions, billing, integrations or webhook destinations. Browser-origin requirements remain for selected cookie sessions; verified CLI transport is not a browser session. The agent-run authenticator retains its existing invalid-bearer refusal.
8. Run the core live Inbox cycle after deployment. No paid AI generation is needed for an authentication change.
9. Open `/cli-auth` while signed out: it 307s to `/login?returnTo=%2Fcli-auth`. Do not expect Authenticating HyperTask CLI before that login. Sign in as QA 985, open `/cli-auth?port=3456` and confirm `Authenticating HyperTask CLI`, `Allow and continue`, `Cancel`, `Local port: 3456`. Do not press Allow unless you will discard the code. Press Cancel and confirm `You chose not to connect the CLI. You can close this window and keep using Hypertask in your browser.` and `Close`; Close lands on the previous board.
10. Open `/login/agent` signed out: 307 `/login?returnTo=%2Flogin%2Fagent`. Signed in with both `htpr-9277-boat-dev-model` and `htpr-7552-agent-code-signin` on, it lands on `/cli-auth?agent=1` with `Sign in an agent` and `Create a free board for your agent`. Press Get a five-minute code. Require `#agent-login-command` to match `hypertask login --code <CODE>`, `#agent-mcp-server` to be `https://mcp.hypertask.ai/mcp`, and the countdown to start near `5:00`. Stop before Approve and connect; let the code expire.
11. Human bearer, in memory only: mint with the QA cookie (`POST /api/cli/generate-code`), exchange without cookies (`POST /api/cli/token-exchange`), then `GET /api/ai-chat/all-sessions` with the bearer. Verified 2026-11-20: 200, every session `userId` 985, then `DELETE /api/mcp/token` with the same bearer 200. Never print the code or token. With no token and with a bogus bearer the route answers 401.
12. Repeat the call with an agent bearer and confirm the refusal. Do not start a paid chat generation.

### Hands-free drive on production

```bash
node .claude/skills/verify-qa/scripts/feature-map-drive.mjs desktop-login --dir /tmp/feature-map-drive
```

Prints `PASS` or `FAIL` per step, writes `result.json` and screenshots into `--dir`, and ends with
`desktop-login ok`. It refuses any base except `https://app.hypertask.ai`, uses the `qa-login` identities,
creates only fixtures its own cleanup removes, and never prints a cookie, token or email address.

## Gotchas

- GET defaults accepts desktop sign-in while POST save still returns 401.
- A shared fallback skips a direct cookie reader or loses the authenticated actor at a legacy adapter.
- A raw Authorization header bypasses an origin guard despite a different selected cookie identity.
- Agent/scoped credentials gain human access, or revoked signed cookies borrow another token.
- Full-login changes silently alter the agent-run authenticator's invalid-bearer refusal.
- `/login/agent` returns not found unless both `htpr-9277-boat-dev-model` and `htpr-7552-agent-code-signin` are on. That is the flags, not a missing route.
- A signed-in person who has not finished onboarding is bounced to onboarding before `/login/agent`, because the onboarding exemption list covers `/cli-auth` but not `/login/agent`.
- There is one pairing gate, the 7552 flag, plus the 9277 split layout for `/login/agent`; "pairing disabled while the flag is on" is not a reachable state.
- Do not press Approve and connect in this run. This map never deletes agents or boards.
- The human CLI code lasts about 2 minutes. The agent code lasts five minutes.
- Do not send a paid AI chat to prove the desktop chat bearer. The session list is the check.

### What proof to collect

Record request method/path, status, asserted actor/board IDs, fixture persistence and cleanup. Keep response projections sanitized; never save credentials or full account objects. Use desktop and phone doctor screenshots plus a short recording of the isolated fixture's real detail view. Mark live credential revocation, administrative actions, billing and external integrations UNREACHABLE when intentionally not mutated; cite their local boundary checks instead of claiming live coverage.

For `/cli-auth` and `/login/agent`, screenshot the consent screen, the declined screen, and the five-minute code screen. Record the session-list status for the human bearer and for an agent bearer. Do not save the code or the bearer.

### Cleanup

Delete only the fixture IDs created by this run through the supported product task APIs. Confirm they are no longer normal tasks. Never delete real tasks, credentials, agents, integrations, teams or boards.

Stop before Approve and connect, so this run creates no agent and no agent board. Let a generated code expire. Press Decline if a claim appears. Do not revoke the QA browser session.
