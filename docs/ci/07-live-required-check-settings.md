## Live required-check settings

The hourly [Required Check Settings workflow](../.github/workflows/required-check-settings.yml)
runs the dependency-free [verifier](../.github/scripts/verify-required-check-settings.mjs)
on free GitHub-hosted runners at minute 17. Manual dispatch is production-only;
checkout always uses `production`. It verifies the default branch, exactly one
active `production-required-checks` ruleset, its branch target and production
include/exclude conditions, and the exact required-context set (without
aliasing). HTPR-9450 makes `pstack-verifier` that whole set, and the monitor
requires exactly it. Drift and unreadable settings still fail the monitor; this
is not a required PR context. Detection lags until the next hourly run, plus
scheduling and any rate-limit wait.

No login merges over the verifier (HTPR-9658). PR 3751 merged over a FAIL
`pstack-verifier` verdict through `gh pr merge --admin` by a login on the
ruleset's bypass list. The ruleset's bypass list must stay empty; the repository
token cannot read that list, so the monitor cannot check it and an administrator
owns it. The VPS merge guard
([gh-merge-guard](../.claude/skills/ship/scripts/gh-merge-guard) with
`ship-check guard`) refuses `--admin`, refuses merges through `gh api`, and
merges only when the newest `pstack-verifier` status from
`hypertask-runners[bot]` on the pinned head is `success`.

CI Tests no longer reads repository settings on PRs or production pushes, and it no longer reads review commit statuses: every non-draft pull request builds and tests, whatever `ai-review` or `claude-review` says (HTPR-9450). Independent
required review contexts continue to block merging without approval.
Previously every production push and CI-policy PR made three settings API calls.
The hourly monitor makes three on a successful first attempt: repository
metadata, ruleset list, and one full ruleset read. Retries add calls.
GitHub REST's
[repository ruleset list](https://docs.github.com/en/rest/repos/rules#get-all-repository-rulesets)
returns summaries, not rules or ref conditions; `includes_parents` includes parent
rulesets, not full details. The
[branch rules endpoint](https://docs.github.com/en/rest/repos/rules#get-rules-for-a-branch)
returns effective rules but not the name/enforcement/target/ref conditions needed
to preserve these assertions. Neither can replace the full ruleset read safely.

Reads use `gh api --include`. A rate-limited 403 or 429 waits for
`x-ratelimit-reset` / `retry-after` (the later time when both apply), logging
`rate limited, waiting Ns until reset`, then retries only that failed read.
Cumulative sleeps are capped at **3900 seconds**, longer than one full
installation window, with a 4,000-second overall budget and a 70-minute step
timeout inside the 80-minute job.

An exhausted wait cap is an allowance refusal, not a settings failure, so it
does not turn the job red. The verifier prints and warns
`Required-check settings: not verified this run`, names the refusal in the step
summary, and writes `verified=false`. It never reports a pass it did not
measure. A successful run writes the verified value to
`.settings-proof/last-verified.json` (timestamp, default branch, ruleset id and
required contexts) and `actions/cache` saves it under the
`required-check-settings-proof-` prefix, so a refused run reports the last
verified value with its age, for example `(3h 12m ago)`, or states that nothing
has been verified yet. Missing usable rate-limit timing, an exceeded overall
budget, other API errors, malformed settings, or a settings mismatch still fail
the check. A real settings change therefore shows late only when the allowance
stays empty, and the age on the warning line is the bound on that delay. Reads
stay at three per successful run; the proof cache costs no REST calls. No paid
runner, service, or dependency is added.

Runner CI watches use the existing `gh-app-token` helper, never the saved user
login: `token=$(gh-app-token) && test -n "$token" && GH_TOKEN="$token" gh pr checks <PR> --repo hypertask-ai/hypertask --watch --interval 120`.
Stop if minting fails; do not fall back. Refresh the token before
restarting a watch. The 120-second interval replaces gh's 10-second default;
compare observed request counts over equal windows before claiming a fleet-wide
reduction. The installation allowance used by `github.token` in Actions is a
different quota from the runner app; moving runner watches does not replenish it.
