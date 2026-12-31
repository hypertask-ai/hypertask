# Parity runner trust updates

**The parity runner executes only CLI artifacts selected by reviewed locks and hashes.** `npm ci --ignore-scripts` verifies the locked package against `runner/package-lock.json` and installs the pinned TypeScript. The CLI itself is the native release binary: both workflows download one exact release, verify its reviewed SHA-256 digest, and execute that file directly.

The npm package and the native binary are pinned separately.

A native release that keeps the same command list moves in one merge: `latestCliRelease.version`, `TRUSTED_CLI_BINARY_VERSION` and `TRUSTED_CLI_BINARY_SHA256` in both workflows, the browser smoke and MCP client eval pins, and the contract, generated inventory and report. `tests/parity-contract.test.cjs` fails when either parity workflow differs from `latestCliRelease.version` or from the browser smoke digest.

Two checks must be green before any pull request merges:

- `parity-contract-trusted` runs the binary, contract and verifier from the protected base. `pstack-verifier` waits for it.
- `production-cli-parity` runs the binary the pull request pins. `ci-tests` waits for it, and `pstack-verifier` waits for `ci-tests`. On pull requests and production pushes it also compares the pins with live npm latest and with the latest `hypertask-ai/cli` GitHub release, so a new native release fails every pull request until the pins move.

A native release that adds commands takes two merges, because the base binary does not know the new commands yet:

1. Register the new commands as `planned` CLI entries with one exact pattern each, regenerate the report, and move `latestCliRelease.version` and every pin in the same pull request. Leave the inventory unchanged. `production-cli-parity` passes `--allow-pending-cli-transition`, which leaves registered planned commands out of the comparison, so it fails only on a command nobody registered.
2. Remove `planned` and regenerate the inventory and report straight after merge 1. Until this lands, `parity-contract-trusted` is red on every other pull request it runs on, and that blocks their merge.

A release that removes commands cannot pass `parity-contract-trusted`, which rejects removed entries. A runner lock change cannot pass it either, because the lock must match the protected base. Both need an administrator merge after review.

An npm package upgrade uses two small merges so an untrusted pull request cannot choose code that the protected-base verifier executes:

1. Keep the current runner and contract unchanged. Review and pin the next npm version in both workflows. `scripts/parity-cli-version.mjs` lets npm latest equal only the pinned version or its exact next patch, so a patch release does not fail production while this review is open.
2. Update the runner lock, contract, generated inventory, and report together. Promote the next version to current in the same merge.

No transition is active now: native CLI 2.0.10 (parity binary v0.2.87) is the current version in the runner lock, the contract and both workflows, and npm latest must equal 2.0.10 or its exact next patch.

The browser smoke contract, MCP client eval, and `latestCliRelease.version` pin the newest native release directly: v0.2.87.

Both parity jobs execute v0.2.87. Its two new commands, `task follow` and `completion powershell`, are in the live inventory and report.

`labels update`, `project label update` and the `hypertask_update_label` tool are not shipped yet. They expire on 2027-01-04. The trusted check accepts a later date, at most 30 days ahead, from seven days before expiry, and only when nothing else in the transition changes.

The next-patch allowance only compares version numbers. The contract, the runner lock and the downloaded binary must still match the reviewed pin exactly, and `parity-contract-trusted` accepts no next version.

The app serves `latestCliRelease.version` from the contract to CLI clients in the `x-cli-latest-version` response header. It is the newest native release in `hypertask-ai/cli` (0.2.x), not the npm wrapper version in `cliPackage` (2.0.x) and it is the binary both parity jobs execute.

The `pull_request_target` check always compares the candidate runner files with the protected base branch and treats candidate source as data only.

Contract policy uses the same two-step rule. Land match or exclusion changes
without the dependent surface change first. When a new job or surface cannot
yet satisfy the completeness rule, add a narrowly matched `planned` object for
that job and surface. It must name the exact future catalog entries, link the
Hypertask follow-up ticket, and expire within 30 days. The trusted workflow
validates candidate source against the protected base contract and exact
baseline inventory, so removals fail while the policy-only change can land.
The implementation PR then removes `planned`; the validator requires removal
as soon as every named entry exists.
