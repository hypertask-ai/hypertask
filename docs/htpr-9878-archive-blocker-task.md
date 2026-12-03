# HTPR-9878 archive trace

Goal: archive blocker tickets normally and keep them out of active boards and blocker lists after refresh.

A ticket's `status` is its storage state (`Normal`, `Archive`, `Deleted`). Waiting-person, blocker-comment and dependency relations are independent metadata. Archiving must preserve that metadata for an explicit restore, without treating the archived ticket as active.

## Cause found in the production paths

- `useUpdateTaskInBoards.removeFromListWithStatus` removes the card from `projectsAll` and posts the archive, but previously left `boardTasks` unchanged.
- `useGetBoards.useGetAllBoards` reuses `boardTasks` for five minutes during a `projectsAll` refresh. That old payload repopulates the card even though the archive write succeeded. This is a client resurrection, not a server restore.
- `blockedPredicate` and `blockedByMePredicate` previously accepted archived/deleted rows carrying waiting markers. They now reject `Archive` and `Deleted`; rows without a status stay eligible. The Blocked-by-me projection rebuilds rows from `project.tasks`, so these predicates must also enforce the active state.
- Nested blocker queries previously selected archived/deleted targets before the final `blockerStillOpen` check. The global soft-delete extension guards top-level Task reads, not nested relation selections.

## Paths traced

| Surface | Production path and result |
| --- | --- |
| Single archive/restore | `pages/api/tasks/(un)archive.ts` → `lib/api/task-writes/archive.ts` → `controllers/tasks/single.ts`. No blocker refusal. The write sets status and lifecycle timestamps; notifications and board/task broadcasts follow. |
| Controller lifecycle | `humanMutationOverride.ts` preserves requested status changes; `taskLifecycleTimestampChanges` updates archive/delete timestamps. Human overrides cancel mutation leases. Agent Done restrictions remain unchanged. |
| Bulk/column archive | `bulk-archive.ts` archives Normal rows transactionally. `useArchiveColumn.ts` uses the same single archive endpoint. Existing bulk/column reconciliation remains unchanged. |
| MCP archive/update | `operations/tasks/archive` → `putAwayTask` → `internalTaskWrite.archiveTaskAsSession` uses the same app archive endpoint. `updateTask` → `fields/persist.ts` → `fields/status.ts` routes status updates through the shared controller. No blocker-specific restore. |
| Active board/reload | `getBoardTasks.ts` uses `getTaskWhere()` (`Normal`). `projects/detail.ts` and full-project includes also select Normal tasks. No archive-status relaxation needed. |
| Blocker chips | `getAllIncludes.blockedByRelationsInclude` → `attachOpenBlockingTasks` → `openBlockingTasks` → `blockerStillOpen`. Now exclude inactive targets in the query too; existing done-column filtering remains. This include also serves MCP task lists and AI current-task reads. |
| Calendar and next-task | `calendarReadModel.ts` and `operations/tasks/next/operation.ts` independently select blocker relations. Their nested targets now require Normal; the existing open-blocker/done checks remain. |
| Blocker lists/inbox | `operations/inbox/list/blockers.ts` and notification synthetic-waiting queries require Normal tasks. Blocked view rows and counts now require Normal too. |
| Refresh/cache | `useGetBoards.ts`, `boardPayload.ts`, `Homepage.patchProjectIntoCache`, `boardSync/reconcileActiveBoardQuery.ts`. Single archive/delete/restore now drops that board's cached `boardTasks` payload, so the next refresh reads fresh. No extra request per archive, so bulk archive keeps its single reconciliation. |
| Undo | `useUpdateTaskInBoards.undoHandler` explicitly restores Normal and already reconciles boardTasks. No automatic unarchive was found in blocker hooks. |
| Waiting sweeps | `setWaitingOn.ts` changes waiting/blocker metadata, not status. `sweepValentinWaitingOn.ts` changes waiting fields, not status. `sweepAutoArchive.ts` only archives. |
| Recurrence | `spawnRecurrence.ts` creates a different ticket with a new identity; it does not restore the archived ticket. Unchanged. |
| Archive/history/trash | Archived-task reads explicitly select Archive. Task-detail relation history is separate from active blocker chips. No `anyStatus` read was added; trashed rows remain excluded by existing top-level guards and the tightened active relation queries. |

## Verification status

No local tests, builds, lint or typechecks were run. No preview or live mutation was performed.

`tests/htpr-9878-archive-blocker-task.test.cjs` exercises the real archive hook, API helper, React Query board refresh/hydration and board-read controller, with HTTP/storage and unrelated enrichment mocked. It primes the warm cache, archives a marked blocker, refreshes, discards the warm cache for a cold read, and explicitly restores. Separate cases exercise the real Blocked predicates and blocker-query builder with Normal, Archive and Deleted inputs. CI `repro-first` must establish failure on production and success on this branch; results are pending.

No feature registry changes: `.github/scripts/feature-flag-gate.mjs` explicitly exempts ordinary `[BUGFIX]` changes without widened UI exposure. Rollback is a revert; no schema or stored-data migration is involved.
