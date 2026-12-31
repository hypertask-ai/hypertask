---
name: formal-verification
description: "Model-check the state machines where a bug costs money, loses a customer's event, or loses a chat message, or lets MCP Code Mode escape the caller's permissions: seat quantity reconciliation under the Redis lease, board webhook delivery retries, the AI chat send queue, and the Code Mode sandbox bridge. Use for /formal-verification, 'is the seat billing still correct', 'recheck the model', or any change to the files listed under Checks."
---

# Formal verification

TLC, the TLA+ model checker, walks every order of steps in a small model of the code and names the shortest path that breaks a property. A test checks the cases someone thought of; this checks every interleaving inside the bounds below.

## Run

```sh
node scripts/formal-verification/run.mjs              # every check
node scripts/formal-verification/run.mjs seat-billing # one check
```

TLC runs once for each property, on its own generated config, so a property expected to hold is explored to the end of the state space. A full run takes about 15 seconds.

Exit 0 means every property matches its record in `verification/formal/checks.json`. Exit 1 prints the property that changed and its counterexample. Exit 2 means an unknown check name.

The first run downloads TLC 1.7.4 to `~/.cache/hypertask-tlc`, pinned by sha256 in the record, and uses `java` from PATH. Set `TLA2TOOLS` to a jar and `JAVA` to a runtime to skip the download. Java 11 or later.

## Read a result with the statechart skill

Read every result, pass or fail, with the pstack `/statechart` skill. It turns each violated property into the shortest path in the words of the product, and draws the whole machine when nothing breaks. Copy none of its commands, options or paths into this file: they change between releases.

## Checks

| Check | Model | Covers | Confirmed against |
|---|---|---|---|
| seat-billing | `verification/formal/seat-billing/SeatBilling.tla` | `src/lib/syncSeatBilling.ts`, `src/lib/seatBillingLock.ts` | this branch |
| webhook-retry | `verification/formal/webhook-retry/BoardWebhook.tla` | `src/lib/mcp/webhooks/outboxDelivery.ts`, `src/lib/mcp/webhooks/queue.ts`, `src/lib/mcp/webhooks/events.ts` | HTPR-9466 |
| chat-send-queue | `verification/formal/chat-send-queue/ChatSendQueue.tla` | `src/lib/aiChat/sessionMessageQueue.ts`, `src/lib/aiChat/queuedMessageOrder.ts`, `src/hooks/MultiPages/AIChat/aiChatSend.ts`, `src/hooks/MultiPages/AIChat/useAiChatSessions.ts`, `src/app/api/ai-chat/add-message/route.ts`, `src/app/api/mcp/chat/pending/route.ts` | HTPR-9617 |
| code-mode-sandbox | `verification/formal/code-mode-sandbox/CodeModeSandbox.tla` | `src/lib/mcp-server/code-mode.ts`, `src/lib/mcp-server/code-sandbox.ts`, `src/lib/mcp-server/code-sandbox-host.ts`, `src/lib/mcp-server/code-sandbox-worker.ts` | HTPR-11255 |

### seat-billing

| Property | State | In plain words |
|---|---|---|
| `JoinNeverDecreases` | holds | A run that is not the nightly reconcile never asks Stripe for a lower quantity than it read. |
| `ReconcileMatchesSeats` | holds | After the nightly reconcile finishes and nothing has changed the seats since, the billed quantity equals the seat count. |
| `LeaseExcludesOverlap` | holds | Two runs are never inside their read-then-write window at the same time. |

Each model action stands for one call in the code:

| Action | Code |
|---|---|
| `Acquire`, `Release`, `LeaseLost`, `Abort` | `withTeamSeatBillingLock`: `SET NX PX`, renew every 15 seconds, `assertHeld`, release in `finally` |
| `Replayed`, `ReplayDone` | `settleSeatBillingWrite`: replay before reading, with the same idempotency key; discard replaced subscriptions/items and definitive rejections |
| `EditSeats` | the mutation callback `mutateAndSyncSeatBilling` runs while the lease is held |
| `ReadDesired` | `adapter.resolveQuantity`, which is `resolveSeatQuantity` |
| `ReadFailed` | `resolveSeatQuantity` throwing on a database error: the run reports `Error` and releases the lease without a write |
| `ReadItem` | `retrieveCurrentSubscriptionItem`, a live `stripe.subscriptionItems.retrieve` |
| `NoWrite`, `Write` | the quantity and `!exact` guards, then `ledger.begin` and `settleSeatBillingWrite` |
| `Landed`, `Answered`, `TimedOut` | the Stripe call: the write is applied, the response arrives, or the 15 second timeout fires while the request stays in flight |

Redis records each intended write before Stripe receives it. After a timeout, the next run replays the same idempotency key before reading the item. Replaced subscriptions/items and definitive Stripe rejections retire the entry. `node verification/formal/seat-billing/repro.cjs` reproduces a late write against the real sync: `join: "Error"`, `reconcile: "RECONCILED"`, `seats: 1`, `billed: 1`, exit 0.

The pre-fix checks remain: `seat-billing-9465` disables `ReplayWrites` and violates `ReconcileMatchesSeats`; `seat-billing-9465-overlap` disables `AbortWhenLeaseLost` and violates `LeaseExcludesOverlap`.

Bounds: one team with one subscription item, seat counts 1 and 2, two runs. The lease is atomic and `assertHeld` throws where the code calls it; seat edits happen only inside a run, because every seat path calls `mutateAndSyncSeatBilling`. The ledger is modelled as one pending slot per team, which is what the Redis key holds. Not covered: pointer repair, pending-cancellation repair, the snapshot refresh, proration choice, the 24 hour ledger expiry, Redis itself, comped teams.

### webhook-retry

| Property | State | In plain words |
|---|---|---|
| `AttemptsBound` | holds | A delivery row never records more attempts than `BOARD_WEBHOOK_MAX_ATTEMPTS`. |
| `PostsWithinCap` | holds | A delivery is never posted to the subscriber more times than the cap allows. |
| `SuccessNotReportedFailed` | holds | A delivery whose endpoint answered 2xx is never marked failed. |

| Action | Code |
|---|---|
| `Claim` | the `updateMany` that takes the row while it is `pending` or `retrying` |
| `PostOk` | `postSignedWebhook` returning 2xx, then `recordDelivered`: the fenced write whose `processingAt` is still this claim's time, or its graft on `status` when the fence matched nothing |
| `PostFail` | `postSignedWebhook` returning a failure |
| `Record` | the fenced failure `updateMany`, then the attempt row |
| `FenceMiss` | the same failure write when the sweep took the lease, so it matches nothing |
| `LeaseStale`, `Sweep` | `PROCESSING_LEASE_MS` passing, then the sweep that returns the row to `retrying` with one more attempt |
| `Exhaust` | the sweep marking rows failed once `attemptCount` reaches the cap |
| `PostPastBound` | the model stops counting posts at `MaxPosts`, so a stuck claim cannot grow the state space |

`SuccessNotReportedFailed` holds because a 2xx and its write are one step and `delivered` is terminal. `recordDelivered` commits the fenced write or the graft in one transaction, so a lease that went stale mid-post still keeps the success. `Bug9466.cfg` replays the fenced-only write, where the success is dropped and a later failure ends the row `failed`: `PostOk`, `Claim`, `PostFail`, `Record`.

`PostsWithinCap` holds because `Claim` takes only `pending` and `retrying` rows: an abandoned `processing` row reaches `retrying` only through `Sweep`, which spends the attempt first. `Bug9466.cfg` also claims a stale `processing` row, which posts and is fenced out in turn, so the endpoint receives more posts than the cap while `attemptCount` stands still: `Claim`, `PostFail`, `Record`, `Claim`, `PostFail`, `LeaseStale`, `Claim`, `PostOk`.

Each check sets the two behaviour constants in its config: `BoardWebhook.cfg` runs the fixed code, `Bug9466.cfg` the pre-fix `Claim` and the pre-fix fenced-only success write.

Bounds: one delivery row, two workers, two attempts, three posts, no retry delays (a claim is allowed whenever the row is pending or retrying). A 2xx and its write are one step, because `recordDelivered` commits the fenced write and the graft in one transaction; a failed post is two, because its write can be fenced out. The post is not gated on the lease, because the code posts first and writes after. Not covered: the 30 day retention delete, authorization and cancellation, the retry queue publish (the sweep is the backup), `src/lib/agentWebhooks/delivery.ts`, and the sweep lease in `src/pages/api/queues/sweep.ts`.

### chat-send-queue

| Property | State | In plain words |
|---|---|---|
| `MessageConserved` | holds | Every submitted message is in exactly one of a chat's queue, in flight, or delivered. |
| `DoneNotQueued` | holds | A message whose send finished is not left in any chat's queue. |
| `FailedSendKeepsQueued` | holds | After a send fails, that message is still in the queue. |
| `ChatSwitchKeepsQueue` | holds | While another chat is open, no unfinished message leaves its queue. |
| `QueueOrderKept` | holds | A message is delivered only after every message queued before it. |
| `QueuedStoredBeforeReply` | holds | A queued human message is stored with a `createdAt` that sorts before the reply row it names. |
| `StoppedReleasesSend` | holds | After Stop, Send is not held any more. |
| `StoppedStreamCloses` | holds | Stop closes the stream. |
| `ReplyEndReleasesSend` | holds | A finished reply never keeps the Send slot. |
| `AcquisitionWindowKept` | holds | A pending-message poll never abandons the transaction queue before the 5000 ms `maxWait` the route passes. |
| `AcquisitionRetried` | holds | A poll whose first transaction acquisition failed, before the callback ran, is retried once. |
| `AcquisitionAttemptsBounded` | holds | A poll opens at most two transactions. |
| `AcquisitionNotReplayed` | holds | A transaction that already ran its callback is never retried. |

Six checks replay the lookup race, four production regressions, and the acquisition retry guard. Each sets constants in its own config; the current model sets the pre-fix behaviour off.

| Check | Pre-fix behaviour it encodes | Property it breaks |
|---|---|---|
| `chat-send-queue-lookup-race` (HTPR-9617) | the reply lookup ran outside the insert transaction, allowing a reply to commit after a null lookup but before the human insert | `QueuedStoredBeforeReply` |
| `chat-send-queue-7785` (HTPR-7785, `db3ed0bc5f`) | the queued human row kept its insert time instead of the reply row's `createdAt - 1`, so history sorted it after the reply it waited for | `QueuedStoredBeforeReply` |
| `chat-send-queue-7767` (HTPR-7767, `f7844f1b5e`) | one in-memory queue per mounted chat, emptied when the chat changed | `MessageConserved`, `ChatSwitchKeepsQueue`, `FailedSendKeepsQueued`, `QueueOrderKept` |
| `chat-send-queue-7794` (HTPR-7794, `6b644aa7cd`) | Stop left the stream open and the send slot held | `StoppedReleasesSend`, `StoppedStreamCloses` |
| `chat-send-queue-9111` (HTPR-9111, `30a65fb461`) | Prisma's default 2000 ms `maxWait` with no retry of a `P2028` before the callback ran | `AcquisitionWindowKept`, `AcquisitionRetried` |
| `chat-send-queue-9111-replay` (guard, not a past bug) | retrying a `P2028` that arrived after the callback had already run | `AcquisitionNotReplayed` |

Each model action stands for one step in the code:

| Action | Code |
|---|---|
| `Compose`, `Enqueue` | the composer, then the `shouldQueue` branch of `handleSendMessage`: `persistentQueue.enqueue`, `prepare`, and `queue.set` |
| `SendQueued` | `drainQueuedMessage`: the head of `persistentQueue.get(sessionId)` goes to `handleSendMessage(next.content, { queuedMessage: next, sessionId })`, which captures the originating session |
| `Accept`, `Refuse` | the `fetch(chatRoute)` response, so `queueAccepted` or a refusal; the queue keeps the message until the send returns `true` |
| `ReplyStored` | the reply row `precedesMessageId` names exists with its own persisted `createdAt` |
| `LookupReply` (bug replay only) | the pre-fix route awaited `resolveQueuedMessageCreatedAt` outside the insert transaction; `lookupStamp` retains its result |
| `Accept` (lookup and insert) | `POST /api/ai-chat/add-message` locks the `ChatSession` row `FOR UPDATE`, then resolves the reply and inserts the human within one Read Committed transaction; reply inserts must acquire a conflicting foreign-key lock on that session |
| `ReplyEnd` | `consumeAiChatStream` reaching its `done` event, then `settleSend` and `drainQueuedMessage(completedSessionId)`, which removes the message from its originating session's queue |
| `Stop` | `handleCancelStream`, then `clearStreamingState` and `settleSendRef.current()` |
| `Switch` | `sessionQueue.sessionId = currentSession?.id`, and the queue the hooks read for the displayed chat |
| `PollStart` to `AcquisitionFail` | `GET /api/mcp/chat/pending`: `prisma.$transaction(callback, { maxWait: 5000 })`, the `transactionStarted` guard, one retry on a `P2028` before the callback, and no retry after it |

**Fixed lookup race (HTPR-9617):** the current model combines lookup and insert in `Accept`. `BugLookupRace.cfg` retains the split actions and the shortest violating path `Compose, Enqueue, SendQueued, LookupReply(null), ReplyStored, Accept`. `tests/htpr-9617-chat-order-postgres.test.cjs` drives the real route against disposable Postgres, attempts a reply write after the null lookup, and proves the session lock blocks that write until the human insert commits. It also checks that an existing reply is backdated and a foreign-session or non-assistant row is ignored.

`QueuedStoredBeforeReply` fails on `chat-send-queue-7785` like this: a message is queued and sent, its reply row is written first, and the accept writes the human row with the insert time, which is later than the reply's `createdAt`. The fixed transaction also prevents a reply from committing between the lookup and the insert.

`MessageConserved` fails on `chat-send-queue-7767` like this: a message is queued in the open chat, the person switches to another chat, and the old queue is emptied, so the message is in no queue, not in flight, and not delivered. `ChatSwitchKeepsQueue`, `FailedSendKeepsQueued` and `QueueOrderKept` fail on the same clear.

`StoppedReleasesSend` and `StoppedStreamCloses` fail on `chat-send-queue-7794` like this: a reply streams, the person presses Stop, and the pre-fix client neither closes the stream nor releases the send, so Send stays dead and nothing queued behind it drains.

`AcquisitionWindowKept` and `AcquisitionRetried` fail on `chat-send-queue-9111` like this: the only transaction slot is held by another request, the poll waits out the pre-fix 2000 ms limit, and the route returns 500 without a second attempt, so the pending messages wait for the next poll.

`AcquisitionNotReplayed` fails on `chat-send-queue-9111-replay` like this: the first transaction enters its callback, throws a `P2028` there, and a retry decision that ignores `transactionStarted` runs the callback a second time.

Three mutations were run against this model to prove the properties can fail. Each was applied to a copy of the spec and reverted.

| Mutation | Property that caught it | Shortest path |
|---|---|---|
| `ReplyEnd` removes from `queue[active]` instead of the originating queue | `DoneNotQueued`, `MessageConserved` | `Compose`, `Enqueue`, `SendQueued`, `LookupReply`, `Accept`, `Switch`, `ReplyEnd` |
| `ReplyEnd` clears `queue[active]` to `<<>>`, rerun with one session so only the queued tail can disappear | `MessageConserved` | `Compose`, `Enqueue`, `Compose`, `Enqueue`, `SendQueued`, `LookupReply`, `Accept`, `ReplyEnd` |
| `SendQueued` pops the head before the send is acknowledged | `MessageConserved`, `FailedSendKeepsQueued` | `Compose`, `Enqueue`, `SendQueued`, `Refuse` |

`timeout 900 node verification/formal/chat-send-queue/repro.cjs` drives the real queue and send hooks through the failed-send and chat-switch traces, and the timestamp helper through the 7785 trace. Its `lookupInsertBugReplay` deliberately replays the old split lookup and insert. The real-route Postgres test is the before/after proof of the fixed race.

Bounds: two messages in one chat, a second chat that holds none, one send at a time, one in-flight message with its originating session captured separately from the displayed chat, one poll with the single transaction slot held and at most two transaction attempts. Time is modelled in 1000 ms ticks: the current model passes 5 ticks of `maxWait`, the pre-fix variant 2. The model assumes the poll's `P2028` either arrives before the callback or while it runs, and combines the reply lookup and human-row insert in `Accept`. Only `BugLookupRace.cfg` separates them, allowing a reply to commit in between. Its `lookedUp` and `lookupStamp` reset on each send attempt, so a retry reads again. Not covered: attachment preparation failing between the composer and the queue, Stop before the server accepts the send, parallel streams, the 2 second drain interval and its retry delays, a reload that rehydrates the queue from sessionStorage, the `FOR UPDATE` wait inside the transaction, the agent heartbeat refresh, and the delivery write itself.

### code-mode-sandbox

| Property | State | In plain words |
|---|---|---|
| `NoRecursiveCodeMode` | holds | A bridged call never runs `hypertask_code_search` or `hypertask_code_execute`. |
| `CallsWithinCap` | holds | No more than `maxCalls` tool calls start, however many promises the script fires at once. |
| `CallerScopeOnly` | holds | Every started call names a tool in the caller's catalog: not hidden, not another caller's. |
| `NoPostDeadlineDispatch` | holds | No queued call starts once the deadline passed or the sandbox tore down. |
| `ReadOnlyScope` | holds | A `hypertask_code_query` script never starts a write action. |
| `JournalComplete` | holds | Every started call is listed in `calls`, whether the script returned, failed or timed out. |
| `PerCallerConcurrencyBound`, `SlotsCoverRunning` | holds | A caller never runs more than two scripts across all servers, and every running script holds a shared slot. |

| Action | Code |
|---|---|
| `Submit` | the `call` bridge in `code-sandbox-worker.ts`: `++calls > maxCalls`, then the message the host adds to `waiting`; a message after the deadline is added and then dropped |
| `Drop` | `dispatch` in `code-sandbox-host.ts` returning on `!active \|\| Date.now() >= deadline` |
| `Refuse` | the `call` callback in `code-mode.ts` throwing on a Code Mode name, a name missing from `catalog`, an action the tool does not have, or a non-read in query mode; a non-read refused in query mode leaves no entry in `calls`, as in the model, and the other refusals are listed there, which the model leaves out |
| `Dispatch`, `Complete` | `executeToolResult` starting the tool, then its result returning; the guard, the lookup and the start run in one synchronous turn |
| `DeadlinePasses`, `TearDown` | `Date.now()` reaching `deadline`; the outer `finally` setting `active = false` and terminating the worker on any exit, the CPU budget included |
| `Admit`, `Release` | `withScriptSlot`: the atomic Redis claim in `claimSharedSlot`, then `releaseSharedSlot` in `finally` |
| `Crash`, `SlotExpires` | a server dying with its slot still held, then `SCRIPT_SLOT_TTL_MS` passing; the 60 second TTL outlasts the 5 second script limit, so a live script never loses its slot |

`CodeModeSandbox.cfg` runs the code as it is, in both script modes. `PlannedQueryMode.cfg` and `PlannedCallerCap.cfg` now describe shipped code too: they check four parallel reads (`startWaitingCalls`) and two scripts per caller (`withScriptSlot`) with larger bounds. `BugNoRecursionOrDeadlineGuard.cfg` turns off three constants at once: `CatalogExcludesCode` (the line that builds `catalog` without the Code Mode tools), `RejectCodeNames` (the explicit recursion throw) and `DeadlineGuard` (both deadline checks). Recursion then reaches `hypertask_code_search` by `Submit`, `Dispatch`; a call queued before the deadline starts after it by `Submit`, `DeadlinePasses`, `Dispatch`. Either recursion guard alone keeps `NoRecursiveCodeMode`.

Two mutations of a copy prove the other properties can fail: chaining every call regardless of `maxCalls` breaks `CallsWithinCap` on the third `Dispatch`; a lookup that also finds hidden and foreign tools breaks `CallerScopeOnly` by `Submit`, `Dispatch`.

Bounds: one read and one write caller tool, two Code Mode tools, one hidden and one foreign tool, `maxCalls` 2 and 3 submissions, one call in flight at a time in execute and up to four in query. The script may submit, throw or finish at any step while `active`. Not covered: the Redis-down fallback, where the cap counts per server, QuickJS isolation itself, memory, stack and JSON size limits, result delivery back into the context, flag or permission changes after the catalog snapshot, rollback of in-flight writes, and the wording of a failed run, where only `hypertask_code_execute` warns about finished writes.

## When a covered file changes

1. Run the check before you read the diff.
2. Decide whether the changed steps still match the model: a step that was one action is now two, a branch moved, a value now has a different range. Update the model from the code, never from the result.
3. If a property that held now fails, the code is wrong, not the model. Leave the property alone, report the finding with its path, and do not fix product code in a verification change.
4. Move the `Confirmed against` commit forward only after the model describes the code again.
5. Add a covered file to `covered` in its `tests/formal-*.test.cjs`, which makes a pull request that touches it run the check.
6. A new check means a model, its `.cfg` with `SPECIFICATION` and `CONSTANTS` only, an entry in `verification/formal/checks.json`, and one `tests/formal-*.test.cjs` that runs the runner for it. The runner adds one `INVARIANTS` line per property.

`/maintain-formal-verification-skill` is the pstack loop for the merges and edits that skipped this skill.
