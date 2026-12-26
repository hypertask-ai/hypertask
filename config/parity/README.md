# Parity runner trust updates

**The parity runner executes only CLI artifacts selected by reviewed locks and hashes.** `npm ci --ignore-scripts` verifies the locked package against `runner/package-lock.json` and installs the pinned TypeScript. The CLI itself is the native release binary: both workflows download one exact release, verify its reviewed SHA-256 digest, and execute that file directly.

Production CLI upgrades use two small merges so an untrusted pull request cannot choose code that the protected-base verifier executes:

1. Keep the current runner and contract unchanged. Review and pin the next native release in both workflows. `scripts/parity-cli-version.mjs` lets npm latest equal only the pinned version or its exact next patch, so a patch release does not fail production while this review is open.
2. Update the runner lock, contract, generated inventory, and report together. Promote the next version to current in the same merge.

No transition is active now: native CLI 2.0.10 (release v0.2.15) is the current version in the runner lock, the contract and both workflows, and npm latest must equal it or its exact next patch.

The browser smoke contract and the MCP client eval run commands instead of comparing catalogs, so they pin a newer release on their own: v0.2.78.

The two parity jobs still execute v0.2.15. All 19 commands v0.2.78 adds are now mapped in `contract.json` as `planned`, so the jobs can move in two merges, back to back and before 2027-01-04:

1. Change only the binary version and SHA-256 in both parity jobs. The parity jobs are red from this merge until the next one, because the planned commands then exist.
2. Remove every `planned` entry v0.2.78 ships, then regenerate the inventory and report from its capabilities. This includes `feedback`, `chat listen`, `chat reply`, `task waiting-on` and `project github`.

`labels update`, `project label update`, `task follow` and the `hypertask_update_label` tool are not shipped yet. They expire on 2027-01-04, and the trusted check accepts a renewal only after that date.

The next-patch allowance only compares version numbers. The contract, the runner lock and the downloaded binary must still match the reviewed pin exactly, and `parity-contract-trusted` accepts no next version.

The app serves `latestCliRelease.version` from the contract to CLI clients in the `x-cli-latest-version` response header. It is the newest native release in `hypertask-ai/cli` (0.2.x), not the npm wrapper version in `cliPackage` (2.0.x) and not the binary the parity runner executes.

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
