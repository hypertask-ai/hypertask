---
name: verify-rigor
description: Measure Hypertask's Rust/Rat-Stack rigor score from a git ref and prove each pillar can go red. Use when checking progress to 100%, a rigor ticket, or whether a change lowered the score.
---

# Verify rigor

## Launch

Run from the repository root. Nothing to build or start. Fetch first, so the score describes production: `git fetch origin production`.

## Doctor

`node --test tests/rigor-verifier.test.cjs` plants one defect per pillar and expects that pillar alone to go red. If it fails, do not trust a score.

## Drive

```sh
node scripts/check-rigor.mjs --ref origin/production --json
node scripts/check-rigor.mjs --no-regression origin/production
node scripts/check-rigor.mjs --ref origin/production --strict
node scripts/formal-verification/run.mjs
```

Without `--ref` it reads committed `HEAD`. Use `--cwd .` to include uncommitted edits. The last command model-checks the state machines, which the score does not cover.

Exit 0 means the check held, 1 means `--strict` or `--no-regression` failed, and 2 means bad arguments or unreadable input.

## Evidence

Save the JSON with the commit SHA from `git rev-parse origin/production`. Quote `overallPct` and the failing counters. Only `passing: true` means 100%.

`widenedIdUnions` counts core IDs unioned with their raw type, such as `UserId | number`, under `src/app/api` and `src/lib`. `sizeCeilings` holds the limits in `scripts/check-file-size.mjs`. Both can only shrink, and a file new to the list fails even when another leaves it, so renaming a listed file fails too. An alias or generic that hides the union is not counted.

CI scores a pull request with production's copy of `scripts/check-rigor.mjs`, so a detector change takes effect on the next pull request.

The detectors match text, so a cast inside a string counts, and a route that validates in an imported helper counts as unparsed.

## Cleanup

The verifier writes nothing. Delete any JSON you saved in the worktree.

## Helpers

- `scripts/check-rigor.mjs`: detectors, `evaluateRigor`, `findRegressions` and the CLI.
- `tests/rigor-verifier.test.cjs`: the clean snapshot and planted failures.
