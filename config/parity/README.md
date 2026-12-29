# Parity runner trust updates

**The parity runner executes only CLI artifacts selected by reviewed locks and hashes.** `npm ci --ignore-scripts` verifies the locked package against `runner/package-lock.json` and installs the pinned TypeScript. The CLI itself is the native release binary: both workflows download one exact release, verify its reviewed SHA-256 digest, and execute that file directly.

The npm package and the native binary are pinned separately.

A native release moves in one merge: `latestCliRelease.version`, `TRUSTED_CLI_BINARY_VERSION` and `TRUSTED_CLI_BINARY_SHA256` in both workflows, the browser smoke and MCP client eval pins, and the contract, generated inventory and report. `tests/parity-contract.test.cjs` fails when either parity workflow differs from `latestCliRelease.version` or from the browser smoke digest. When the release adds or removes commands, `parity-contract-trusted` is red on that one pull request, because it still runs the previous binary and contract from the protected base. It is not in the verifier's required checks. Compare the inventory diff with the new binary's `capabilities --json` before merging.

An npm package upgrade uses two small merges so an untrusted pull request cannot choose code that the protected-base verifier executes:

1. Keep the current runner and contract unchanged. Review and pin the next npm version in both workflows. `scripts/parity-cli-version.mjs` lets npm latest equal only the pinned version or its exact next patch, so a patch release does not fail production while this review is open.
2. Update the runner lock, contract, generated inventory, and report together. Promote the next version to current in the same merge.

No transition is active now: native CLI 2.0.10 (parity binary v0.2.85) is the current version in the runner lock, the contract and both workflows, and npm latest must equal 2.0.10 or its exact next patch.

The browser smoke contract, MCP client eval, and `latestCliRelease.version` pin the newest native release directly: v0.2.85.

Both parity jobs execute v0.2.85. Its two new commands, `task follow` and `completion powershell`, are in the live inventory and report.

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
