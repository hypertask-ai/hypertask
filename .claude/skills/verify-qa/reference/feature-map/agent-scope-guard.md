# Agent board scope guard

## Sub-features

- `agent-board-scope-guard` Agent board scope guard.

## How to get to it (user POV)

The `agent-board-scope` lane of the `Run independent static checks` step in `ci-checks` runs on production pushes and non-draft pull requests that need a build. Docs-only PRs skip the scanner; draft PRs skip the job. It inventories App Router APIs, Pages APIs and MCP operations, then scans agent-capable entry files for direct `prisma.project/task/comment` reads, updates and deletes that skip the shared agent scope helpers, against the reviewed exceptions and the debt list in `.github/scripts/agent-scope/`. This is infrastructure, with no app UI or account writes.

## Driving it with agent-browser

Read the guard from GitHub, not from an app page:

```bash
gh run list --workflow ci-tests.yml --branch production --limit 1
gh run view <run-id> --log | grep -E 'static gate agent-board-scope|Agent scope: '
```

Require `new=0` and `Agent scope targets: entries=N` in the hundreds. On the 2026-11-19
production push for `9f4249280d` the real scan printed
`Agent scope targets: entries=564, with_board_delegate=108` and
`Agent scope: findings=17, excepted=9, debt=8, new=0`. The same job also runs
two-file self-tests that print `entries=1` and a deliberate `new=1`; read the last block
with the hundreds, not the fixture lines. The negative control is a throwaway non-draft PR
and belongs in a separate run.
After the guard is merged and its production deployment succeeds, read the production push
`ci-checks` run for the merge commit: the lane `agent-board-scope` (log group
`static gate agent-board-scope`) must pass and print `Agent scope: findings=..., new=0`
(`.github/workflows/ci-tests.yml:465,615`, `.github/scripts/agent-scope/scope_scan.py:86-88`).
`ci-tests` is the required summary job that needs `ci-checks`; it carries no guard step of its
own. That is the positive control.

For the negative control, branch a throwaway PR from current production. Append one unscoped query such as `prisma.task.findFirst({ where: { id } })` to a real agent route (for example `src/app/api/agents/[agentId]/activity/route.ts`). Open a non-draft PR targeting production. Never merge it. Confirm the `ci-checks` job fails at the lane `agent-board-scope` with `New unscoped query:` naming that file and line, and that the self-test lines before it passed.

## Gotchas

- A file prefilter or target list that silently drops agent routes (check `Agent scope targets: entries=N` stays in the hundreds).
- Python or Semgrep install drift: the step pins Python 3.12 from the tool cache and installs from hash-locked requirements.
- Stale debt after a refactor moves a listed call; the fix is deleting that debt entry, never re-adding it.
- Exceptions edited without the PR body approval line.
- `ci-checks` runs other diff-only lanes in the same step (`guarded-writes`, `flag-stubs`, `no-raw-toast-error`, `project-access-spread`). A red `ci-checks` can come from any of them; judge this guard only by the `static gate agent-board-scope` group and its `new=0` line.
- `project-access-spread` fails a change that adds a spread project access filter. Combine filters with `withProjectAccess`, as `src/app/api/projects/planning/route.ts` does.

### What proof to collect

Checklist written before QA; check-run metadata and guard-step logs for the positive (production push) and negative (throwaway PR) runs; closed throwaway PR metadata and confirmation its branch no longer exists. Doctor: merge SHA production deployment success, login HTTP 200, and /my-tasks signed in with a QA account, with desktop 1440x900 and phone 390x844 screenshots. Record account id, never credentials.

### Cleanup

Close the throwaway PR unmerged and delete only its own branch. No QA board or production settings are changed.
