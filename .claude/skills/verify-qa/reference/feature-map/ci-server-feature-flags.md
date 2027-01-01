# Server feature-flag check

## Sub-features

- `server-feature-flag-check` Server feature-flag check.

## How to get to it (user POV)

Production pull requests report `feature-flag-gate`.
The trusted production evaluator checks candidate Git blobs.
It never executes candidate application code.
No app screen, account or flag mode changes.

## Driving it with agent-browser

No browser. Drive the evaluator with `gh` plus a small pinned git clone. The
critical rule: run **today's** `.github/scripts/feature-flag-gate.mjs` from the
checkout, with the replay clone as `cwd`. Running the script from the pinned
base checkout instead silently uses the old evaluator, which passes every
server-only diff (verified 2026-11-20).

1. Build the replay clone and fetch both candidates:
   `git init /tmp/ffg && cd /tmp/ffg && git remote add origin
   https://github.com/hypertask-ai/hypertask.git` then
   `git fetch --depth=1 origin ca43cb83a35eabcd5d2e76e9fa7772e14e004be8
   d1f4309ee18d0594707f4a215fae56b2aa756da8
   9248c34e59a412d5054b36da190372fa3cf2f7e5`, then `git fetch --deepen=300`
   until `git merge-base` answers for both pairs.
2. `git update-ref refs/remotes/origin/production
   ca43cb83a35eabcd5d2e76e9fa7772e14e004be8` and check it out detached.
3. `export FEATURE_FLAG_TYPESCRIPT_PATH=<repo>/node_modules/typescript/lib/typescript.js`
   and require that file exists before running.
4. First candidate, from `/tmp/ffg`:
   `node <repo>/.github/scripts/feature-flag-gate.mjs "HTPR-7723 [CLI/MCP/AI]
   MCP and CLI can set blocked by person" ca43cb83… d1f4309e… /tmp/decision-first.txt`
   exits 1 and names `src/lib/flags/definitions/htpr-7723-<name>.ts` plus the
   changed server files.
5. Final candidate, same shape with `9248c34e…`: exits 1 since the evaluator
   began requiring a flag in every changed high-risk file. It names
   `src/lib/api/task-writes/waiting-on.ts` and `src/lib/tasks/setWaitingOn.ts`
   (verified 2026-12-28). For a passing case, replay the merged retirement
   PR 5404 in a second clone: pin `refs/remotes/origin/production` to
   `1ff717b53db20c5bf7fe98322365c4ca84529c60`, then run the title `HTPR-11206
   [REFACTOR] Retire completed OAuth redirect signing flag` with that base and
   head `db11cfa164cfa989c9613bb3880705e8e73a9e5a`. It exits 0 and writes
   `exempt-ui`.
6. `git rev-parse refs/remotes/origin/production` still prints `ca43cb83…`.
   If it prints the current tip, or the result says `No changed file matches
   the UI-change path filter.`, the replay was vacuous: re-pin and rerun.
7. Live head check: `gh api
   repos/hypertask-ai/hypertask/commits/<open-pr-head>/statuses --jq
   '.[]|select(.context=="feature-flag-gate")|{state,description}'`.
8. Fleet and parser evidence:
   `gh run list --workflow=feature-flag-gate.yml --limit 10`, then read
   `.github/workflows/feature-flag-gate.yml` on `production` for the trusted
   parser install and `FEATURE_FLAG_TYPESCRIPT_PATH`.

## Gotchas

- Runtime high-risk scanning skips flag definition and key metadata files
  (`src/lib/flags/definitions/`, `src/lib/flags/definitions.ts`,
  `src/lib/flags/keys.ts`) and `src/lib/flags.ts` lines that only add retired
  keys, so retiring an expired flag never reads as an ungated money, access,
  deletion or email change. Those files are validated by the definition rules
  instead.
- Server-only changes bypass the UI-only early return: today's evaluator has a
  server branch, but a pinned historical base may not.
- A retirement PR deletes the flag definition, keys and retired `e2e/smoke/flag-modes` entries, and lowers `maxFlags` in `.github/scripts/feature-flag-ceiling.json` to the new definition count plus headroom slack (114 for 107 definitions after HTPR-9261, 115 for 108 definitions after HTPR-10285, 117 for 110 definitions after HTPR-10284, 122 for 115 after HTPR-10283, following 130 for 123 after HTPR-10280, then 139 for 132 after HTPR-10275, 144 for 137 after HTPR-10271, 149 for 142 after HTPR-10270 and 159 for 152 after HTPR-10266). The gate refuses any increase, so a retirement that leaves the ceiling above the count passes but wastes the headroom.
- A retirement's changed `src/` files must equal the gate's own re-fold of the base file, which calls `foldFlagOnExtended` in `.github/scripts/fold-flag-on.mjs` with each flag's identifier and key. A file folded by an older folder, or by hand, fails; refold it from the current base with `scripts/bulk-retire-flags.mjs`.
- `singleFlagRemoval` in `.github/scripts/feature-flag-gate.mjs` passes each flag's string key alongside its identifier to `foldFlagOnExtended`, matching `scripts/bulk-retire-flags.mjs`, so dynamic imports, non-awaited `isFeatureEnabled`, `featureFlagCandidateUserIds` and string-literal reads verify identically in both.
- `singleFlagRemoval` allows removing retired flags' entries from `e2e/smoke/layout-lock.flag-changes.json`; any other change to that file in such a removal fails the gate. Outside a removal, a pull request edits an entry when the flag's approved layout changes, as HTPR-11401 did for `htpr-10923-thumb-buttons`.
- A retirement is all Everyone or all Off, read per key from `e2e/smoke/production-flag-modes.json` or the definition's `defaultMode`; a mix fails. Off retirements re-fold changed `src/` files with `foldFlagOffExtended` (or `forceFlagOff`) to `false`, add each key to both `RETIRED_FEATURE_FLAG_KEYS` and `RETIRED_SERVER_ONLY_OR_OFF_KEYS`, delete `{"mode":"OFF"}` mode files, and pass with `This pull request only removes dead OFF feature flag <keys>.`
- A retirement may delete a dead `src/` file only when no `src/` file at head still imports it. Off: the file must name a retired flag or be imported only by files the PR changes or deletes. Everyone: a folded file must have reached it through imports, and framework entry files such as routes and pages are refused.
- When a deleted file only re-exports flag symbols or maps names to them, the gate runs `inlineFlagHelper` on each importer before re-folding it, so `themeFlagKeys.system` folds like the flag itself. `foldFlagOnExtended` flattens folded object spreads and drops keys they overwrite.
- Folding the last flag out of a local object map removes the map and an unused `await featureFlagsForUser(...)` behind it. The fold returns nothing when other code still reads the emptied map.
- An Off retirement may delete `src/styles/tailwindThemes/<theme>.css` only when a retired key is `htpr-<n>-<theme>` and nothing in `src/` at head mentions the file. Its importer must match the fold with that one import line removed.
- `foldFlagOnExtended` also prunes unreachable statements and unused imports after folded returns, falls back cleanly on shadowed hook aliases, folds local object-map flag properties, default `isFeatureEnabled` parameters, chained dynamic flag loaders, and side-effect-preserving awaited flag arguments.
- A client hook pretends to gate server behavior.
- Discarded, unrelated or unchanged reads count as coverage.
- Real MCP wrapper callbacks appear unreachable.
- Discarded or lazy generator callbacks appear live.
- Server success excuses unrelated UI changes.
- A new decision token escapes owner-review routing.
- A replay run from the pinned base checkout, or with a stale
  `refs/remotes/origin/production`, silently passes server-only diffs with `No
  changed file matches the UI-change path filter.` and writes `automerge`.

### What proof to collect

Save the first, final and retirement CLI outputs with exit codes, the
retirement decision file (`exempt-ui`), the pinned production ref before and after, and a live
open-PR feature-flag-gate status. Use base `ca43cb83…`, not the feature
branch's older fork point, and run today's evaluator from the repo, not the
base checkout. A decision file needs the fourth argument; the workflow calls
the CLI with three and publishes only a status description, so do not expect
a decision token from the workflow itself.
The check is bounded syntax evidence; review still judges complete flag coverage.
Existing title and label exemptions remain unchanged.
No product flag is needed for this infrastructure change.

### Cleanup

No production settings or customer fixtures change.
Retain sanitized evidence outside the worktree.
