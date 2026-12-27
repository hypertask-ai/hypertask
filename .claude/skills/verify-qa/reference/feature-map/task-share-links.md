# Task share links

## Sub-features

- `task-share-links` Task share links. The public page is `src/app/share/page.tsx`; it renders the shared task server-side for a signed-out visitor and the footer stacks on a phone (`SharedTaskPageFooter` in `src/components/PageComponents/TaskDetail/SharedTask/Footer/Footer.tsx`). Only a signed `ht_session` counts as signed in; a bare `nookies_user` cookie is cleared by `src/proxy.ts` and never checks board membership or opens `/detail`.
- `board-read-only-share` `/share/project` (`src/app/share/project/page.tsx`) opens with `?id=<invite key>`. The invite dialog copies it as the read-only view (`src/components/Modals/commands/inviteMember.tsx`). A live key shows that board's columns and tickets with no editing, the document title `<board> • Hypertask` (set client-side after hydration), and the line `Part of the team? You're almost there to begin working in Hypertask` plus **Sign up or Login**, which opens `/invite?key=<invite key>`. A missing, unknown, or expired key redirects to `/unauthorized`; it does not show the board.
- `agent-task-share` An agent token can `POST /api/mcp/tasks/share` with `{ "taskId": <id> }` and `GET /api/mcp/tasks/share?taskId=<id>`. A successful body is `{ success: true, share }` where `share.link` is `/share?id=<shareId>`, `share.isPublic` is true when a live share exists and the task is not Deleted, and a second POST reuses that live share. A Deleted task or a board whose status is not Normal answers 403 `This board does not allow sharing a ticket` on POST.

## How to get to it (user POV)

A board member opens a task and copies its share link (`src/components/Modals/ShareTaskModal/index.tsx`, `POST /api/share/createShareLink`, signed in). The link is `https://app.hypertask.ai/share?id=<shareId>`. The board read-only link is `/share/project?id=<invite key>`, copied from the invite dialog. An agent uses `POST /api/mcp/tasks/share` and reads the same link back with GET. Someone who opens it sees the shared task (`POST /api/share/getSharedTask?shareId=<id>`); after they sign in or sign up, the app calls `POST /api/members/share` with the `shareId` to join them to the task's board (`joinProjectFromShareURL` in `src/hooks/General/useAuth.tsx`).

## Driving it with agent-browser

1. As team owner 4036, create a share link for a task on **QA Team Board** (board 7283) through the task's share action, or `POST /api/share/createShareLink` with `{taskId, projectId}`.
2. Without any login, `POST /api/members/share` with `{"shareId":"<id>","userId":<any id>}`: must answer 401 JSON and add nobody.
3. Signed in as another QA account, `POST /api/members/share` with that `shareId` and a different user's `userId` in the body: only the signed-in account may join; the body `userId` is ignored (HTPR-7178).
4. Open the share URL signed in and confirm the shared task shows.
5. As owner 4036, copy **Read only view** from the invite dialog. Open `/share/project?id=<invite key>` signed out. The board columns show, and **Sign up or Login** goes to `/invite?key=<invite key>`. Open `/share/project` with no `id`, and again with an expired key, and confirm the board does not show.
6. `POST /api/mcp/tasks/share` for a Normal task on board 7283. Expect 200, `share.isPublic` true, and `share.link`. GET the same `taskId` and expect the same link. Call POST again and expect that same link, not a second row.

Worked on production, 2026-11-20, QA 985, a disposable task on board 7049:

```bash
ht-verify api POST /api/share/createShareLink --data '{"taskId":<task>,"projectId":7049}' --confirm --state "$QA_STATE"
# 200 {message:"\"New Link Generated\"", data:{link:"https://app.hypertask.ai/share?id=<uuid>", type:"Anyone"}}
ht-verify open "https://app.hypertask.ai/share?id=<uuid>" --wait body   # signed in: redirects to /detail/project-7049/<index>
curl -s "https://app.hypertask.ai/share?id=<uuid>" | grep -c "<task title>"   # >0 signed out: the public share renders server-side
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' -X POST -H 'content-type: application/json' -d '{"shareId":"x","userId":985}' https://app.hypertask.ai/api/members/share
# 401 {"message":"Unauthorized"}; nobody is added
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' https://app.hypertask.ai/share/project
# 307 https://app.hypertask.ai/unauthorized
curl -s -w '\n%{http_code}\n' -X POST -H 'content-type: application/json' -d '{"taskId":<task>}' https://app.hypertask.ai/api/mcp/tasks/share
# 401 {"success":false,"error":"Unauthorized. Invalid or missing authentication token.","reason":"missing_token"}
```

The two agent calls need an agent bearer token: `verified-unreachable: agent
MCP token on board 7049's team; tried POST /api/mcp/tasks/share without one,
got 401 missing_token`. Do not mint a token to force it.

The board read-only key is also `verified-unreachable: no invite key exists for
this run and creating an invite emails a real address; tried /share/project
(307 /unauthorized) and the invite dialog route`.

## Gotchas

- Routes trusting a `userId` from the request body instead of the login (HTPR-7178 here, HTPR-7162 for board invites).
- Domain-restricted links showing the task to people outside the domain (HTPR-7174).
- `/share/project` reads an invite id, not a task share id. A task link is `/share?id=<shareId>`. POST share refuses a Deleted task and a board that is not Normal. GET still returns `isPublic: false` for a Deleted task.
- The signed-out `/share` payload is an allowlist: `src/lib/tasks/publicSharedTask.ts` selects and rebuilds every field, people carry only a name and avatar, and stored activity JSON is rebuilt key by key. A new visible field needs a line there first (HTPR-11111).
- Both share routes render outside `FlagProvider`, `AuthProvider` and `UndoProvider`. A shared component that reads `useUndoContext` (the shared task page reaches it through `TasksProvider` and `useStarAndPin`) gets the inert fallback context, because nothing on the share segment can undo anything (HTPR-10180).

### What proof to collect

Checklist written before QA; the no-login response (status and body); the signed-in response and the board's member list showing only the signed-in account was added; a screenshot of the share page. Record account ids, never credentials.

### Automated evidence

`node --test tests/htpr-11111-public-share-redaction.test.cjs` feeds full user, team and board rows through the share page's readers and fails if the payload holds an email, uid, billing id, Google account or board AI instruction.

`node --test tests/htpr-7178-share-join-session-user.test.cjs` exercises the share-join route: signed-out calls add nobody, and signed-in calls ignore a different userId in the body.

The `open public task share signed out` test in `e2e/smoke/prod.spec.ts` creates a disposable task, creates its public link through `POST /api/share/createShareLink`, then opens the link in a signed-out browser context and fails on a missing shared title, a missing **Sign up or Login** action, an error page, or a `Root page error` / `must be used within` console or page error. It runs on the post-deploy desktop and mobile browser check (`.github/workflows/prod-health.yml`), the nightly feature-map live pass, and after every merge to `production` in `browser-smoke-desktop` and `browser-smoke-mobile`. `node --test tests/htpr-10255-public-share-browser-smoke.test.cjs` holds that contract.

### Cleanup

Remove any QA account that joined board 7283 only for this run, and delete the share link if the app allows it.
