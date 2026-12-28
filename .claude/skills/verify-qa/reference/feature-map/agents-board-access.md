# Agents and board access

Written from the HTPR-7574 live QA runs (PRs 1835 and 1847).

## Sub-features

- `cross-team-identities` Cross-team identities.
- `existing-agent-login-recovery` Existing-agent login recovery.
- `wiki-agents` Open `/wiki/agents`. The page title is Universal agent onboarding. It renders the shared guide: read AGENTS.md and this page, claim a ticket before code, use one managed agent token for board writes, and leave merge to trusted review. AGENTS.md also carries the opt-in feature flag rule: only money, access, deletion, email, or root hydration changes require an Owner + QA flag, and routine changes ship directly.
- `shared-email-layout` The first agent-connection email and the first completed-task email use the shared onboarding layout. The connection subject is "Your agent is connected" and the button is Open your board. The first-task subject is "Your agent just finished its first task", with Review the work and Invite a teammate. Each kind sends once.
- `agent-team-bound` With `htpr-7179-agent-team-bound` on, GET /api/mcp/agents adds `team_bound` on each owned agent. True means that agent's sign-in is limited to one team. The field is only true or false. Off omits it. An agent credential is refused with "Agents cannot list managed agent identities."
- `agent-feature-discovery` GET /api/mcp/features lists that user's enabled feature-kind flags plus Inbox, Decisions, My Tasks, Search, and Reports, with URLs where the catalog has them (`htpr-7322-agent-feature-discovery` retired; always on). Hello names the same catalog. An agent that creates a page titled like one of those destinations still gets the page, plus a warning that the destination already exists.
- `agent-role-screen` Team settings, Agents, at `/settings/team-agents` shows Read, Write, or Admin. The team owner can press Change role and pick one. Read sees boards and tasks. Write also edits tasks and creates boards. Admin also gives other agents access. A native agent has no Change role button. An agent token cannot change roles.
- `mcp-act-as-agent` A person's MCP connection can pass `as_agent` so comments, tickets, decisions, and inbox writes are stored as an agent that person owns, and only on boards that agent already belongs to. Agents ensure gets or creates that named agent and tells the caller to pass the id as `as_agent`, with no extra token. An agent credential and a management key cannot use `as_agent`.
- `connect-overlay` With the first-task pointer on, the owner's seeded starter board shows a Connect your agent overlay before the first-task pointer, while that board still has no real task and the agent is not connected. Skip posts to dismiss it. The overlay does not mint an MCP token until the person picks a client and reaches the connect step.
- `add-existing-agent` Board settings, Agents, at `/settings/board-agents` shows Add existing agent. The picker searches agents that person owns. Groups are AVAILABLE AGENTS, NOT ON ANY BOARD, and UNAVAILABLE (no ON THIS TEAM). Add confirms, then toasts that the agent was added to the board. The add rule itself does not change.
- `agent-access-request` With `htpr-7582-agent-access-request` on, an agent can ask its human owner for board access. The owner sees it in Inbox, Decisions split (`/inbox?split=Decisions`): the agent name, "asks to join" the board "as a member", the reason, Decline, and Approve. Approve adds a plain member, the same as ticking Board access, and does not change the role. A board in another team cannot be approved. The agent posts project_id and a reason of 1 to 1000 characters to POST /api/mcp/agents/board-access-requests. A link on the card opens `/agents/<id>` with `boardAccess` set to that board, which expands Board access and highlights the row. Off blocks new requests and decisions. Grants already made stay.
- `agent-self-join` With `htpr-10265-agent-self-join` (OWNER_AND_QA) on, an owned agent adds itself to a board its human owns or administers, including a brand-new agent on no board and a board in another team. Both entry points work with the agent's own credential: `PATCH /api/mcp/agents/<id>` with `{add_project_ids:[<board>]}`, and `POST /api/mcp/projects/<board>/members` with its own id as `userToAdd`. The decision is `src/lib/mcp/agents/selfJoin.ts`, runs inside the write transaction, and both routes finish in `src/utils/controllers/agents/boardMembers.ts`. For that self-join only, `src/lib/mcp/operations/projects/[projectId]/members/operation.ts` skips its owner and admin pre-checks, so an unknown board, a board the human neither owns nor administers, a teamless board, a revoked or archived agent, or a team-pinned agent aiming at another team's board returns HTTP 403 `Ask a member of board <id> to run: hypertask project invite <id> --user <agent-id>`. Adding another agent or a person keeps every existing check. Off keeps today's refusals on both routes, and `htpr-9625-agents-join-boards` on its own still allows only the same-team self-join. A CLI browser login (`hypertask login`, owner approval) creates the agent with no team pin while `htpr-10287-device-login-unpin` (`OWNER_AND_QA`) is on, in `src/lib/auth/devicePairing.ts`, so that agent self-joins any board its human owns or administers; `src/lib/mcp/agents/selfJoin.ts` ignores the stored team pin of a device-paired agent only, and `src/lib/mcp/auth/verifyJwt.ts` drops the team scope from the returned credential context for it, after all signature, digest and binding checks pass. A management-key agent keeps `devicePairingId` null and stays limited to its one team.
  - Preview check: prove self-join authorization with one API call. `POST /api/mcp/projects/<id>/members` with `{"userToAdd":"<agent>"}` as that agent's own credential returns HTTP `200` and the response text `added`, because the seeded agent `<agent>` is already a member of the seeded board `<id>` and the self-join is idempotent on an already-joined board. Before HTPR-10265 this same call returned HTTP 403 forbidden, so the 200 proves the self-join authorization passed. Do not send `PATCH /api/mcp/agents/<agent>` with a made-up integer board id such as `123`: an invented id is a nonexistent board and returns 403, which is not a feature result.
- `agent-create-refusal` An agent credential that calls `POST /api/mcp/admin/agents` gets HTTP 403, not the generic 401, with `error` "Agents cannot create other agents", `command` `hypertask login --name "<agent-name>"`, `recoveryUrl` `https://app.hypertask.ai/agents`, and a `message` naming one-click owner browser approval, an owner login, or `--management-key`. The same payload answers the agent route and the management route; a missing or invalid token still answers 401 and a read-only management key still answers 403.
  - Preview check: prove clean-room agent onboarding with two API calls, both as the verifier's seeded agent bearer. `POST /api/mcp/projects/<id>/members` with `userToAdd` set to `<agent>` returns HTTP `200` and the response text `added`, because `src/lib/mcp/operations/projects/[projectId]/members/operation.ts` answers `status: "added"` for an agent that is not an existing email member, so a re-run still says `added`. Then `GET /api/mcp/hello` with action-level `auth: "agent"` returns HTTP `200`, which never depends on the browser cookie session. Set no other `expectText`, never to `"<agent>"` or to the seeded agent id: the payload carries a numeric `agent.id`, the placeholder never appears in the body, and the step fails with `response text missing`. Do not plan an `api` step expecting HTTP `403` on `POST /api/mcp/admin/agents` in the preview verifier: that refusal needs a nested agent credential the preview does not hold and is proven by `tests/htpr-10272-agent-onboarding-smoke.test.cjs` and `@id:agent-onboarding-lifecycle`.
- `agent-onboarding-lifecycle` The `@id:agent-onboarding-lifecycle` smoke test in `e2e/smoke/prod.spec.ts` runs on production (`prod-health.yml`) and on PR smoke, one desktop-only clean-room pass: it creates a throwaway agent as a signed-in person, then with only `Authorization: Bearer <token>` requires `GET /api/mcp/hello` to return the new agent id, requires the nested-create 403 below, and reads the signed-in person's effective flags from `GET /api/flags`. Self-join `POST /api/mcp/projects/<board>/members` on its own id must return 200 with `success: true` when `htpr-10265-agent-self-join` is on for that user, and 403 when it is off (a plain PR smoke user is not owner 6 or QA 985). `finally` deletes the throwaway agent with `DELETE /api/mcp/agents/<id>`, so no agent row is left behind.
  - Preview check: prove clean-room agent onboarding with two API calls, both as the verifier's seeded agent bearer. `POST /api/mcp/projects/<id>/members` with `userToAdd` set to `<agent>` returns HTTP `200` and the response text `added`, because `src/lib/mcp/operations/projects/[projectId]/members/operation.ts` answers `status: "added"` for an agent that is not an existing email member, so a re-run still says `added`. Then `GET /api/mcp/hello` with action-level `auth: "agent"` returns HTTP `200`, which never depends on the browser cookie session. Set no other `expectText`, never to `"<agent>"` or to the seeded agent id: the payload carries a numeric `agent.id`, the placeholder never appears in the body, and the step fails with `response text missing`. Do not plan an `api` step expecting HTTP `403` on `POST /api/mcp/admin/agents` in the preview verifier: that refusal needs a nested agent credential the preview does not hold and is proven by `tests/htpr-10272-agent-onboarding-smoke.test.cjs` and `@id:agent-onboarding-lifecycle`.
- `cross-team-agents` One owned agent can be granted boards in more than one team that its owner belongs to. The add-existing picker labels the eligible group AVAILABLE AGENTS and includes those other teams. Cross-team conversation stays private to the owner and that agent. An agent that already crossed teams keeps its original team.

## How to get to it (user POV)

- Open **Agents** at `/agents`, or board command center → **Manage agents**. The command navigates to `/agents`, not the legacy modal.
- Pick an owned agent at `/agents/<id-or-slug>` and expand **Board access**. Archive, delete, and each board membership change run through `src/app/agents/[agentId]/useAgentBoardAccess.ts`.
- Board desktop: **Invite team members → Invite to Board (share)**. Phone: **Commands → Invite people** opens the same picker.
- QA is user 985, state `~/.config/hypertask-videos/storageState-qa.json`, owned QA Sandbox 7049 at `/project?id=7049`, team `08f79efd-770e-4e32-9728-65e6d29ec893`. Never navigate to or mutate boards 15/4060 or use Valentin's account. Lists may contain other boards; that is not permission to visit them.
- `/wiki/agents` is the Universal agent onboarding page. Open it and read the heading and the Start here list.
- Shared email layout has no screen. It is the message the board owner receives the first time an agent connects, and the first time that owner's agent completes a task.
- The team-bound field is on the owner's agent list from GET /api/mcp/agents, not a separate screen.
- Feature discovery is GET /api/mcp/features for the signed-in connection, and the warning on an agent-created page whose title matches a built-in destination.
- Agent roles are Team settings, then Agents: `/settings/team-agents`.
- Act-as-agent is an MCP write from a person's connection, using `as_agent` on a comment, ticket, decision, or inbox action.
- The connect overlay is the Connect your agent dialog on the owner's seeded starter board, before the first-task pointer.
- Add existing agent is Board settings, then Agents: `/settings/board-agents`, button Add existing agent.
- An access request lands in the owner's Inbox, Decisions split, at `/inbox?split=Decisions`.
- Cross-team grants use the same Board access control and the same Add existing agent picker. The flag changes which teams that picker will offer.

## Driving it with agent-browser

Agent lists are not always read-only for QA. `GET /api/agents/owned` can create a default Hyper AI agent and board membership on every accessible team that lacks an active owned agent; `GET /api/agents?teamId=<sandbox-team>` can seed that team too. Establish pre-existing agent and membership ids through non-seeding reads before opening these lists or the invite picker. Stop if seeding could affect a board outside the permitted QA scope. Record any automatically seeded ids separately from the two throwaway fixtures.

1. Doctor: read the merge SHA's successful Production deployment, require `POST /api/app-shell/bootstrap` HTTP 200 and `slices.user.data.id=985`, and capture signed-in `/my-tasks` with `phone-shot.sh --state` before judging the feature.
2. Confirm effective flags with `GET /api/flags`: `htpr-7574-invite-picker-latest-members` must be true for 985. Effective flags do not prove configured modes; read those with `ht-flag get`. Do not change flags or use admin credentials.
3. Create two throwaway agents through **Agents → Agent Chat → Add agent**, which creates them unattached. Keep one (`-u`) never on any board. For the other (`-w`), owner detail → **Board access** → check QA Sandbox; require add response 200 and membership after reload. Team listing must confirm write role. Do not use the ordinary board-attaching creation flow for `-u`.
4. Keep the writer's credential in memory only. Account 985 is Owner+QA, so `htpr-9625-agents-join-boards` and `htpr-10265-agent-self-join` are on. `PATCH /api/mcp/agents/<writer-id>` with its own credential and `{add_project_ids:[7049]}` is a same-team board the owner can invite to: require HTTP 200 and membership on 7049, then remove that membership again through owner Board access before continuing and record both responses. The same PATCH with `{add_project_ids:[<board in another team the owner owns or administers>]}` must also return HTTP 200 and set `crossTeamHomeTeamId` to the agent's original team. `POST /api/mcp/projects/<board>/members` with `{userToAdd:<writer-id>}` must return HTTP 200 for the same boards and add the membership. A board the owner cannot open, an unknown board id, or a teamless board returns HTTP 403 exactly: `Ask a member of board <id> to run: hypertask project invite <id> --user <writer-id>`, never HTTP 400. With `htpr-10265-agent-self-join` off, the same 7049 PATCH returns that 403 and membership stays unchanged, and the invite route answers HTTP 403 `User does not have permission to add members to this project`. The refusal still happens before the admin-role check.
5. Production MCP endpoint is `POST https://app.hypertask.ai/mcp`, not `/api/mcp`. With the writer credential call `hypertask_projects`, action `invite_member`, input `{project_id:7049,userToAdd:<writer-id>}`. Preserve the full redacted JSON-RPC envelope. Expect HTTP 200, `result.isError=true`, and the exact safe reason `Ask a member of board 7049 to run: hypertask project invite 7049 --user <writer-id>` followed by `Access denied. Use a credential with the required scope and confirm membership in the target board.` This in-app tool keeps its self-invite refusal while the flag is on; only the members route and the agent PATCH accept the self-join. Do not invent a top-level authorization code absent from the wire. A read-only pass has no disposable agent credential, so this and the writer's own `PATCH` are `verified-unreachable: needs an agent created through Agents > Agent Chat > Add agent; tried GET /api/agents/owned and the owned agent detail page`.
6. Owner may cancel removal without changing membership, then remove/add `-w` through **Board access**. Both mutations must return 200; reload and query membership after each. Leave `-w` on 7049 and `-u` untouched and unattached.
7. `GET /api/agents?teamId=<sandbox-team>` must include owned `-u` with `boards:[]`. The invite picker is **flat** and offers this row as **Add to board**. There is no grouping acceptance requirement in that picker. `/agents?group=board` uses **No board**. The label **Not on any board** exists only in unreachable legacy `src/components/Modals/Agent/manage.modal.tsx`, not the current command entry point.
8. Judge 24 independent fresh-context first opens: porcelain, graphite, amoled, dia × desktop 1440x900 and phone 390x844 with mobile UA/touch × three opens. Await completion and parsing of team agents, board agents, and all member requests, then another 1500 ms quiet. Record every judged open, including missing rows. Anything below 24/24 is FAIL, not a retry-until-green. Never click the unattached row during this check. A single open proves only that the picker renders: `verified-unreachable: needs 24 fresh contexts and ~4 minutes; tried /settings/board-agents on sandbox 7049 with the flags account`, which reached `Add existing agent` and the group titles.
9. Prove non-owner exclusion only with an independently established non-owned fixture. Save ids only. If none exists in permitted scope, record UNREACHABLE with the closest real owned/team/member-id and positive-picker path; an all-owned response is not a negative control. Do not create another identity or change someone else's agent.

### Wiki, mail, list, catalog, roles, act-as, overlay, picker, and requests

10. Open `/wiki/agents`. Require the heading Universal agent onboarding and a Start here step that names AGENTS.md. Do not follow links onto board 15.
11. For `shared-email-layout`, use one throwaway connection and one throwaway first task on sandbox 7049. Record the connection subject "Your agent is connected" and the first-task subject "Your agent just finished its first task", plus the Open your board, Review the work, and Invite a teammate labels. Repeat the same events and require no second mail. Do not print the recipient address.
12. For `htpr-7179-agent-team-bound`, call GET /api/mcp/agents as the owner. Require `team_bound` true or false on each agent and no team id in that field. Call the same route with an agent credential and require HTTP 403 and the sentence "Agents cannot list managed agent identities." With the flag off, require the field absent.
13. Call GET /api/mcp/features as the owner. Require Inbox, My Tasks, Search, and Reports, and Decisions only when that destination is enabled for this user. Create one page whose title is Inbox and require HTTP success, the page url, and a warning that Inbox already exists.
14. For `agent-role-screen`, open `/settings/team-agents` as the team owner. Require the Read, Write, and Admin line and Change role on a non-native agent. Pick Write and require the toast that the agent is now Write. Open the same screen as a non-owner and require the label with no Change role button.
15. For act-as-agent, from the owner's MCP connection, ensure one throwaway agent and then write one sandbox comment with `as_agent` set to that id. Require the write to be attributed to that agent. Repeat with an agent credential and require "An agent credential cannot act as another agent; use as_agent from a signed-in person's connection."
16. For the connect overlay, open the owner's seeded starter board before any real task and before any agent connection, with the first-task pointer on. Require the dialog Connect your agent and no MCP token until a client is chosen. Press Skip and require the dialog gone.
17. For add existing agent, open `/settings/board-agents` on sandbox 7049. Require Add existing agent. Search the throwaway name, choose it, press Add, and require the toast that it was added. Reload and require the agent in the board list. Do not remove a pre-existing agent.
18. For `htpr-7582-agent-access-request`, from the throwaway agent, post a same-team request for sandbox 7049 to POST /api/mcp/agents/board-access-requests with a short reason. Open `/inbox?split=Decisions` as owner 985. Require the ask, Decline, and Approve. Approve and require the text that the agent was added as a member and that no role changed. A request for a board in another team must say it cannot be approved. With the flag off, require no new decision row. Do not approve a request for a board outside the QA sandbox.
19. For cross-team agents, follow the cross-team identities steps below. Also open Add existing agent on the second board and require the group title AVAILABLE AGENTS.

### Hands-free drive on production

```bash
node .claude/skills/verify-qa/scripts/feature-map-drive.mjs agents-board-access --dir /tmp/feature-map-drive
```

Prints `PASS` or `FAIL` per step, writes `result.json` and screenshots into `--dir`, and ends with
`agents-board-access ok`. It refuses any base except `https://app.hypertask.ai`, uses the `qa-login` identities,
creates only fixtures its own cleanup removes, and never prints a cookie, token or email address.

## Gotchas

- Self-access returns only an admin-role error rather than actionable owner steps.
- MCP discards safe authorization reasons or leaks arbitrary unsafe text. Schema refusals do not prove unknown-message redaction.
- A superseded members effect closes over an older owned-agent list and overwrites the newer picker rows. PR 1847 ignores superseded answers behind `htpr-7574-invite-picker-latest-members`; repeat fresh-context checks after deployment.
- Source from the legacy modal is mistaken for reachable production UI or a flat picker is incorrectly failed for lacking legacy grouping.
- A screenshot is captured before requests finish, or a shrinking desktop viewport is mislabeled as a real phone context.
- Pixels alone are mistaken for persistence; an empty non-owner result is mistaken for exclusion proof.
- A second connection or a second completed task is treated as proof of the shared email. Each mail is sent once.
- `team_bound` true is read as a team id. The field is only a boolean.
- A page-title warning is treated as a failed create. The page is created, and the warning is extra.
- Change role on a native agent is expected. That button is omitted.
- `as_agent` from an agent credential or a management key is treated as a flag miss. Those credentials are refused even when the flag is on.
- Skip on the connect overlay is treated as a failed connect. Skip dismisses the dialog.
- Add existing agent is confused with creating an agent. It only attaches an agent the person already owns.
- Approve on an access request is expected to change the agent role. It adds a plain member only.

### What proof to collect

Write GATES.md first. Record deployment SHA/id/state, bootstrap status/id, effective flags, signed-in doctor screenshot, UI fixture creation and writer add, exact self-denial, owner cancel/remove/add and reload memberships, full redacted MCP envelope, and team API projection of ids/owner/boards/role. Save a per-attempt table and PNGs across every theme and viewport, with request settlement and fresh context ids. Render JSON tables to PNG with PIL, not ImageMagick @file. Preserve missing-row attempts and distinguish pre-judgment automation/bootstrap interruptions from feature outcomes.

Record command navigation to the register and the reachable No board group without asserting legacy labels. Name unreachable paths and closest alternatives. Follow verify-qa Feature map / Doctor / Run / Cases format, with PASS/FAIL/UNREACHABLE bullets pointing inside the new run folder. Never print or persist credentials, cookies, storage-state copies, traces, HAR, token screens, or raw credential-bearing responses. Read supplied acceptance criteria without fetching forbidden board 15; no ticket/GitHub writes or repository tests/builds/tsc/next.

### Cleanup

Delete only this run's recorded names/ids through owner detail **Archive or delete → Delete agent → confirmation**. Match DELETE by method and route family, because UUID detail URLs can canonicalize to slugs. Require HTTP 200 deletion and HTTP 404 detail for each, reload Agents and verify names absent, and confirm both ids absent from owned/team lists. Compare pre-existing ids against the baseline, accounting separately for automatic seeds. Do not delete default agents as throwaway fixtures or remove them just to restore the original list count; list reads can recreate them. Never revoke all tokens, alter other agents, change tasks, or write flags.

### Cross-team identities

For cross-team agents, use one throwaway QA-owned agent and two QA-owned sandbox boards in different teams. Record the agent ID once, add it to the first board, then add the same ID to the second through Board access. Reload both boards and verify the same identity in the mention results and assignment list. Pair this with a foreign-team refusal, and a team-bound credential refusal. Never change a real lead's credentials or remove an existing identity.

An agent that enters cross-team use keeps its original team durably. Turning the rollout Off denies its later-team grants without promoting another board when the original board is removed. Cross-team conversations remain private to owner and agent permanently, including older history and notifications; rollback must never restore teammate chat access. Read, send, drafts, history, polling and broadcasts all need the paired owner-allowed / teammate-refused proof.

Mention results come from `GET /api/tasks/searchByParam?param=<name>&projectId=<board>`. Assignment options come from `GET /api/members/getAllForAssignees?projectId=<board>` (`boardAgents`). The board agent list uses `GET /api/agents/all?projectId=<board>`. Each must contain the same agent ID only after an explicit Accepted board grant. Never confuse a register candidate with an assigned board member. Team agent responses must not expose another team's boards or comment timestamps.

Use QA 985 for browser evidence. A specifically requested real-board check may use authorized read-only CLI/API surfaces, not the owner's browser or cookies. Record any inaccessible picker as UNREACHABLE, with the exact permission reason; an API membership record alone is not visual picker proof.

### Existing-agent login recovery

For HTPR-8861, use one recorded throwaway EXTERNAL agent owned by QA 985 on
sandbox board 7049. Never rotate a fleet lead or an existing QA watcher.

- Revoke only this run's fixture. The Access key panel says "No key. Generate
  one to reconnect this agent." and permits Generate a key for everyone. That
  button turns the agent on with `PATCH /api/agents/<id>` `{"revoked": false}`,
  which returns the new key. Record
  the unchanged agent ID and board grants; do not capture the displayed credential.
- Keep the new token in memory only. Verify `/api/mcp/hello` accepts it, and a
  previously issued token remains refused. Reload the owner detail: no plaintext
  token may return from the read API or remain visible after reload.
- An agent session and a different owner cannot issue a login. Removed team
  bindings must fail closed rather than issuing an unbound credential.
- Rotating a revoked agent is refused with 409 and changes nothing, on both
  `POST /api/agents/<id>/mcp-token` and `POST /api/mcp/agents/rotate-token`
  (HTPR-11135). Turning it on is the only way back.
- CLI `agents rotate-token --id <fixture-id>` uses the same identity, with either
  an owner login or an authorized management key. Native `status` verifies the
  current credential with the server and exits nonzero for revoked logins;
  unreachable servers are unverified, not authenticated. `status` must not refresh.
- Native `update` checks public GitHub releases without sending Hypertask
  credentials. Authentication errors name the recovery page and commands.
- Keep the flag restricted until another runner completes visual QA. Clean up
  only this run's recorded fixture through its owner detail surface.
