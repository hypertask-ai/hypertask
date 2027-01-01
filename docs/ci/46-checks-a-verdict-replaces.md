## Checks a verdict replaces (HTPR-9450, second pass)

pstack's shipping playbook: green CI and an approving bot review are not
verdicts, and a few cheap checks plus an independent agent verdict beat a wall of
gates. The first pass made `pstack-verifier` the only required context. This pass
takes three more lanes off the pull request, each because a rule it enforced is
now enforced by the verifier or by a lane that was already running.

### UX sign-off

The `ux-signoff` lane is gone (HTPR-9864). Its hourly chain stopped dispatching it
first, then the gate, its script and its tests were deleted. Visible UI no longer
waits on a pre-build wireframe sign-off: it ships behind a ticket-specific Owner + QA
flag, `feature-flag-gate` still checks that flag, and live proof plus clear review
notes go on the ticket before the flag widens to Everyone. See
[`.claude/reference/flags.md`](../../.claude/reference/flags.md).

### Feature-map coverage

The coverage-growth counter left the pull request gate (HTPR-9512). A pull
request no longer has to grow the map: `.github/scripts/feature-map-coverage.cjs`
and its unit test are deleted, because no workflow, report or nightly run read
them once the lane went. What a pull request keeps is the
[feature-map change gate](../ci.md#feature-map-change-gate-htpr-9415): a new
feature or improvement still needs its area page, and a bugfix, refactor, polish
or cleanup must stay inside areas the map already cites.

### The feature-map citation check

It stays in the Monday 03:37 UTC run of
[`feature-map-weekly.yml`](../.github/workflows/feature-map-weekly.yml) and on
manual dispatch. The pull request trigger moved into `skills-evals`: the same
offline fixture test and the same dependency-free checker run in that job when a
skill, map, ops-map or weekly-file path changes, so a stale citation still fails
the pull request that introduced it without a second workflow.

### Repro first

A `[BUGFIX]` pull request's proof is now the `repro-first` job inside
`ci-tests.yml`, which replaced the separate workflow. It is the same job and the
same script: it skips when no source file changed, and otherwise requires a
changed test to fail on the merge base and pass on the head. It fails its own
step and is not part of the `ci-tests` summary, so a missing proof is loud without
silently reddening the build check.

### The review precheck in CI Tests

`ci-tests` no longer reads `ai-review` or `claude-review` before it starts. The
prepare step that stopped the build on an already-red review is gone, with the
`statuses: read` permission it needed, so a review is advice and never a gate: a
non-draft pull request builds and tests whatever the bots said. pstack's
shipping playbook counts only the independent agent verdict, and a review that
steps a build away buys nothing a red check on the head does not already say.

### Test lanes on a pull request

A production push runs the full suite in seven pool lanes plus one serial lane.
Since HTPR-9848 a pull request runs the selector's pick in the same seven pool
lanes plus one serial lane, so a full-suite pull request waits about half as
long on its slowest lane as it did on three. The lane plan is the same
`shard-tests.mjs` partition, and `--check`, `--prove` and the shard matrix all
read the same two numbers.
