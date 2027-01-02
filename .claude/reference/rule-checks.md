# Agent rule checks
`node scripts/check-rule-table.mjs` and `tests/agent-rule-check-table.test.cjs` verify the [AGENTS.md](../../AGENTS.md) Always rows, gate paths and registered ESLint IDs. `nothing yet` records an enforcement gap, not permission to skip a rule.

| Rule | Enforced by |
| --- | --- |
| Board reads use `hypertask`; writes use `vcc`. | `.claude/skills/vcc/bin/vcc`, `tests/htpr-10274-board-sync-wip-brake.test.cjs` |
| Check `ship-identity` before writing. Never copy credentials. | `.github/workflows/gitleaks.yml` |
| Never access ticket content through database tools. | `scripts/check-no-db-ticket-reads.mjs`, `tests/no-db-ticket-reads.test.cjs` |
| Claim before investigating or coding. Respect active claims. | `.claude/skills/ship/scripts/ship-claim.test.sh`, `.github/workflows/ship-scripts-tests.yml` |
| Add only your agent. Preserve human assignees. | nothing yet |
| Branch from `origin/production`; target `production`. | nothing yet |
| Name the PR author family: a bare `Author-Model:` line or a matching commit trailer. | `scripts/pstack-verifier.mjs`, `tests/pstack-verifier.test.cjs` |
| One ticket, one PR. Leave auto-merge off. | `.github/scripts/pr-title.cjs` binds this pull request only. `.claude/skills/fix-bug/scripts/open-pr.sh` refuses a second open PR for the same runner, tested by `tests/open-pr-script.test.cjs`. Auto-merge is nothing yet |
| Never stash or discard another session's changes. | nothing yet |
| Never use the archived `hypertask-ai/hypertasks` repository. | `scripts/check-no-archived-repo.mjs`, `tests/no-archived-repo.test.cjs` |
| Verify the successful production deployment and live behavior before Done. | `.github/workflows/prod-health.yml` |
| Clean only your own finished worktree and branch. | nothing yet |
| No explanatory code comments. Express intent in code. | `eslint-local-rules/no-comments.mjs` |
| Create AI provider clients only in `src/app/api/ai/_lib/aiFunding.ts`. | `eslint-local-rules/ai-funding-provider-clients.mjs`, `tests/ai-funding-provider-clients-rule.test.cjs` |
| Agent and person ids stay distinct in assign, mention and lifecycle code. | `src/lib/identity.ts`, `tests/identity-brands.check.ts`, `tests/identity-brands.test.cjs` |
| Trashed rows never show in a read; only trash and restore reads spread `anyStatus`. | `eslint-local-rules/soft-delete-reads.mjs`, `tests/htpr-9718-deleted-reads.test.cjs` |
| A ticket number never changes after creation. | Only getNextUniqueTaskIndex mints it, and a create, board read, move response, manifest seed or update never derives, caps or drops it: `eslint-local-rules/ticket-number-writes.mjs`, `tests/htpr-9842-ticket-number-writes.test.cjs` |
| Feature flags are opt-in: new money or customer-email changes, and major new visible UI features, default to an Owner + QA flag; routine bugfixes, access hardening, data-deletion fixes, speed optimizations and small UI tweaks ship to Everyone; high-risk paths and root hydration changes still require a flag. | `.github/workflows/feature-flag-gate.yml`, `.github/scripts/feature-flag-gate.mjs`, `.github/scripts/feature-flag-ceiling.json`, `tests/feature-flag-gate.test.cjs`, `tests/feature-flag-ceiling.test.cjs` |
| Any active Valentin-owned manager session executes his direct chat flag switch (including Off) immediately with no extra confirmation; runners never switch Off without his approval; failures hold at Owner + QA. | `tests/mcp-flags-route.test.cjs`; agent tokens cannot claim or change manager names: `tests/htpr-10694-manager-name-lock.test.cjs`, `tests/htpr-9364-agent-self-profile.test.cjs` |
| Hypertask board: 15 (https://app.hypertask.ai/project?id=15). | `tests/board-sync-stop-hook.test.cjs` |
| Agent work runs on subscriptions; pay-per-use AI APIs need Valentin's yes; monthly free Anthropic and Google API gifts are client-only. | `scripts/check-no-paid-api-tooling.mjs`, `tests/no-paid-api-tooling.test.cjs` |
| Never re-ask a settled policy decision in .claude/reference/settled-decisions.json (Option 1 AI auto-release and 400-line flag-deletion cap exemption are live). | `scripts/check-settled-decisions.mjs`, `tests/settled-decisions.test.cjs`, `.claude/skills/vcc/bin/vcc` |
| Every action and picker belongs in the Ctrl+K menu or existing modals, never popover or dropdown menus. | `eslint-local-rules/ui-patterns.mjs`, `tests/ui-patterns.test.cjs`, `scripts/check-wireframe-hypertask.mjs`, `tests/wireframe-hypertask.test.cjs` |
## Codebase and CI gates
| Constraint | Gate file | Check or ESLint rule |
| --- | --- | --- |
| No new Pages Router API files under `src/pages/api/` | `eslint-local-rules/legacy-stack-gates.mjs` | `legacy-stack/no-new-pages-api` |
| No new `axios` imports | `eslint-local-rules/legacy-stack-gates.mjs` | `legacy-stack/no-new-axios-imports` |
| No new `nookies` imports | `eslint-local-rules/legacy-stack-gates.mjs` | `legacy-stack/no-new-nookies-imports` |
| Constant first format string in API `console.*` calls | `eslint-local-rules/legacy-stack-gates.mjs` | `legacy-stack/no-tainted-console-format` |
| Self-hosted local fonts only (`next/font/local`) | `eslint-local-rules/style-guide.mjs` | `hypertask-style/no-google-fonts` |
| Reuse shared choice menus, view-save actions, and selection styles | `eslint-local-rules/ui-patterns.mjs` | `hypertask-ui/no-new-choice-menus`, `hypertask-ui/no-new-view-save-actions`, `hypertask-ui/no-new-selection-styles` |
| Every Prisma write is awaited, returned or chained, because a bare one never runs | `eslint-local-rules/no-bare-prisma-writes.mjs` | `hypertask-prisma/no-bare-prisma-writes` |
| AI provider clients, raw provider hosts and provider keys only in `aiFunding.ts`; the baseline of older raw callers only shrinks | `eslint-local-rules/ai-funding-provider-clients.mjs` | `ai-funding/no-direct-provider-clients` |
| No silent fallback to paid Vercel AI Gateway or local $200 Anthropic spend-counter lockouts | `src/app/api/ai/_lib/aiFunding.ts` | `tests/htpr-9685-ai-funding.test.cjs` |
| No explanatory code comments; express intent in code | `eslint-local-rules/no-comments.mjs` | `local/no-comments` |
| Every skip-list entry names its rule, a human owner and an expiry date; no new skip-list file and no inline `eslint-disable` without them | `scripts/check-skip-metadata.mjs`, `scripts/lib/skip-lists.json` | `tests/rule-skip-metadata.test.cjs`, `.github/workflows/ci-tests.yml` |
| Access checks run inside the save they protect: guards take the `guardedWrite` transaction client, never the global `prisma`; Stripe seat writes go through `settleSeatBillingWrite`; a change fails only on violations it adds | `scripts/check-guarded-writes.mjs`, `eslint-local-rules/guarded-writes.mjs` | `tests/htpr-9843-guarded-writes-lint.test.cjs`, `.github/workflows/ci-tests.yml`, `hypertask-guarded-write/no-guard-client-cast` |
| Project access filters combine with other filters through `withProjectAccess`, never by spreading; a change fails only on spreads it adds | `scripts/check-project-access-spread.mjs`, `eslint-local-rules/project-access-spread.mjs` | `tests/htpr-11134-project-access.test.cjs`, `.github/workflows/ci-tests.yml`, `hypertask-project-access/compose-access` |
| Tests add no literal unkeyed async `isFeatureEnabled` stubs; keyed CommonJS stubs reject retired and unstated keys | `scripts/check-flag-stubs.mjs`, `eslint-local-rules/flag-stubs.mjs`, `tests/helpers/flags.cjs` | `tests/htpr-10106-keyed-flag-stubs.test.cjs`, `.github/workflows/ci-tests.yml` |
| Server fallback first-screen snapshots never seed browser-persisted preference atoms | `src/lib/firstScreen/boardDisplay.ts`, `src/utils/Providers.tsx` | `tests/htpr-9961-display-type-boundary.test.cjs` |
| Source files under `src/` stay within line limit; frozen ceilings for legacy files only shrink | `scripts/check-file-size.mjs`, `scripts/check-rigor.mjs` | `tests/file-size-limit.test.cjs`, `tests/rigor-verifier.test.cjs` |
| Required PR status checks cannot deadlock behind narrow workflow `paths:` filters | `.github/workflows/dependabot-lane.yml` | `tests/workflow-path-filters.test.cjs` |
| One AI model per class across pickers and saved preferences; replace old picks together | `src/lib/aiModelOptions.ts` | `tests/model-class-unique.test.cjs` |
| Every app change builds the live site at the production memory cap before merge (pstack `principle-prove-it-works`) | `.github/workflows/ci-tests.yml` | `tests/build-memory-config.test.cjs` |
| Agent scripts under `.claude/` never query task or comment tables directly | `scripts/check-no-db-ticket-reads.mjs` | `tests/no-db-ticket-reads.test.cjs` |
| Assignee loops guard `agentId` before treating `userId` as a person | `scripts/check-assignee-agent-identity.mjs` | `tests/assignee-agent-identity.test.cjs` |
| Redis locks release with a token-checked compare-and-delete script; reminder notification queries scope `agentId`; task archive writes set `archivedAt`; `scripts/state-machine-guards-baseline.json` only shrinks | `scripts/check-state-machine-guards.mjs` | `tests/htpr-10398-state-machine-guards.test.cjs`, `.github/workflows/ci-tests.yml` |
| Agent startup instructions stay within byte budget with live links, real hook paths and no retired stubs | `scripts/check-agent-docs-hygiene.mjs` | `tests/agent-docs-hygiene.test.cjs` |
| A closed, unmerged pull request returns a review card to In Progress; another open pull request, Done, QA or Backlog keeps the card where it is | `.github/workflows/ci-tests.yml` | `tests/htpr-10274-board-sync-wip-brake.test.cjs` |
| An agent starts no new board 15 work while it holds more than three cards across AI Review and QA; read failures fail open, `VCC_ALLOW_WIP_OVERFLOW=1` bypasses | `.claude/skills/vcc/bin/vcc` | `tests/htpr-10274-board-sync-wip-brake.test.cjs` |
