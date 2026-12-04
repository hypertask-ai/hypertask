## Feature-map citation check (YPER4-610)

The non-required `feature-map-check` job in
[feature-map-weekly.yml](../.github/workflows/feature-map-weekly.yml) runs Mondays
at 03:37 UTC and on manual dispatch. The pull request trigger moved into
`skills-evals` (HTPR-9450), whose paths cover the maintenance skill, the
feature-map and ops-map pages, this workflow and the weekly live file. It runs only the tiny offline fixture
test and dependency-free checker with Node 24 on free GitHub-hosted Ubuntu,
pinned actions, `contents: read`, no installs, secrets or paid AI calls.
It checks index completeness, repository-path citations and API-route resolution;
problems fail the job and appear in the step summary. It is not a required check
and does not alter the ruleset. Existing stale pages are reported, not allowlisted.

The separately installed user timer performs bounded source-only Codex reads and
files at most one drift ticket per ISO week on board 11514 (labels `CI` and
`Hypertask CI`). It never drives the app. The Monday live run and board filing
are documented in [docs/ci.md](../ci.md#feature-map-citation-check-yper4-610).
The `File fleet-board weekly result` step uses `HYPERTASK_FLEET_BOARD_MCP_TOKEN`,
the CI Boss board credential, because `HYPERTASK_MCP_TOKEN` is Error Alerts on
board 15 only. CI Boss is already a member of board 11514.
The same job files on a manual dispatch with `head=production` and
`journey=inbox-cycle`, which is how a week's live proof is re-run on demand.
A runner ships documentation repairs through `/ship` and executes only the listed
live recipes with `verify-qa` after deploy. See the
[maintenance skill](../.claude/skills/maintain-verification-skill/SKILL.md) for
installation, state, load holds, limits and offline tests.

## Feature-map change gate (HTPR-9415)

A `[FEATURE]` or `[IMPROVE]` pull request that changes a source file under
`src/app/` or `src/components/` must add or edit a feature-map page for every
area it touches. The check runs as one lane of the static gates inside
`ci-tests`, so it costs no extra job, and it reads the pull request diff and the
map pages in the same checkout. Areas are the first directory under `src/app/`
or `src/components/`; a changed page covers an area when it cites the area path
or a changed file in it in backticks. A pull request that breaks the rule fails
with a message naming
`.claude/skills/verify-qa/reference/feature-map/` and the uncovered areas.

`[BUGFIX]`, `[REFACTOR]`, `[POLISH]` and `[CLEANUP]` pull requests must stay
inside areas the map already cites (HTPR-10042). They pass with no map edit when
every area they touch is already cited by a page at the head commit, and fail
naming the uncovered areas when one is not. `[INFRA]` and every other tag stay
exempt.

The tag can be changed after the pull request is opened, and `ci-tests` does not
rerun on a title edit, so the same check runs again in the title-sensitive
`pr-guards-trusted` workflow. It reads the file list and the changed map pages
through the pull request API, reads the unchanged pages from its pinned
`production` checkout, and fails the required `pr-title` context, which keeps a
retag from slipping past the gate.
