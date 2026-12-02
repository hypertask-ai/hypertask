# Agent rule checks
`node scripts/check-rule-table.mjs` and `tests/agent-rule-check-table.test.cjs` verify the [AGENTS.md](../../AGENTS.md) Always rows, gate paths and registered ESLint IDs. `nothing yet` records an enforcement gap, not permission to skip a rule.

| Rule | Enforced by |
| --- | --- |
| Board reads use `hypertask`; writes use `vcc`. | nothing yet |
| Check `ship-identity` before writing. Never copy credentials. | `.github/workflows/gitleaks.yml` |
| Never access ticket content through database tools. | nothing yet |
| Claim before investigating or coding. Respect active claims. | `.claude/skills/ship/scripts/ship-claim.test.sh`, `.github/workflows/ship-scripts-tests.yml` |
| Add only your agent. Preserve human assignees. | nothing yet |
| Branch from `origin/production`; target `production`. | nothing yet |
| Name the PR author family: a bare `Author-Model:` line or a matching commit trailer. | `scripts/pstack-verifier.mjs`, `tests/pstack-verifier.test.cjs` |
| One ticket, one PR. Leave auto-merge off. | `.github/scripts/pr-title.cjs` binds this pull request only. `.claude/skills/fix-bug/scripts/open-pr.sh` refuses a second open PR for the same runner, tested by `tests/open-pr-script.test.cjs`. Auto-merge is nothing yet |
| Never stash or discard another session's changes. | nothing yet |
| Never use the archived `hypertask-ai/hypertasks` repository. | nothing yet |
| Verify the successful production deployment and live behavior before Done. | `.github/workflows/prod-health.yml` |
| Clean only your own finished worktree and branch. | nothing yet |
| No explanatory code comments. Express intent in code. | `eslint-local-rules/no-comments.mjs` |
| Create AI provider clients only in `src/app/api/ai/_lib/aiFunding.ts`. | `eslint-local-rules/ai-funding-provider-clients.mjs`, `tests/ai-funding-provider-clients-rule.test.cjs` |
| Trashed rows never show in a read; only trash and restore reads spread `anyStatus`. | `eslint-local-rules/soft-delete-reads.mjs`, `tests/htpr-9718-deleted-reads.test.cjs` |
| Wireframes use only live app tokens. | `.claude/skills/wireframe/scripts/wireframe.test.sh`, `.github/workflows/ship-scripts-tests.yml` |
| Wireframes need eight fresh theme captures. | `.claude/skills/wireframe/scripts/wireframe.test.sh`, `.github/workflows/ship-scripts-tests.yml` |
| Sign-off needs a `/wireframes/` link. | `.claude/skills/wireframe/scripts/wireframe.test.sh`, `tests/ux-signoff-gate.test.cjs` |
| Agents never switch Off; an agent-set Off returns on its comment link, never Everyone; Valentin's Off needs his yes. Failures hold at Owner + QA. | `tests/mcp-flags-route.test.cjs` |
| Hypertask board: 15 (https://app.hypertask.ai/project?id=15). | `tests/board-sync-stop-hook.test.cjs` |
| Coding and agent work runs on subscriptions; pay-per-use AI APIs are forbidden unless Valentin approves; monthly Anthropic and Google free API gifts are client-only. | nothing yet |
## Codebase and CI gates
| Constraint | Gate file | Check or ESLint rule |
| --- | --- | --- |
| No new Pages Router API files under `src/pages/api/` | `eslint-local-rules/legacy-stack-gates.mjs` | `legacy-stack/no-new-pages-api` |
| No new `axios` imports | `eslint-local-rules/legacy-stack-gates.mjs` | `legacy-stack/no-new-axios-imports` |
| No new `nookies` imports | `eslint-local-rules/legacy-stack-gates.mjs` | `legacy-stack/no-new-nookies-imports` |
| Constant first format string in API `console.*` calls | `eslint-local-rules/legacy-stack-gates.mjs` | `legacy-stack/no-tainted-console-format` |
| Self-hosted local fonts only (`next/font/local`) | `eslint-local-rules/style-guide.mjs` | `hypertask-style/no-google-fonts` |
| Reuse shared choice menus, view-save actions, and selection styles | `eslint-local-rules/ui-patterns.mjs` | `hypertask-ui/no-new-choice-menus`, `hypertask-ui/no-new-view-save-actions`, `hypertask-ui/no-new-selection-styles` |
| AI provider clients created only in `aiFunding.ts` | `eslint-local-rules/ai-funding-provider-clients.mjs` | `ai-funding/no-direct-provider-clients` |
| No explanatory code comments; express intent in code | `eslint-local-rules/no-comments.mjs` | `local/no-comments` |
| Every skip-list entry names its rule, a human owner and an expiry date; no new skip-list file and no inline `eslint-disable` without them | `scripts/check-skip-metadata.mjs`, `scripts/lib/skip-lists.json` | `tests/rule-skip-metadata.test.cjs`, `.github/workflows/ci-tests.yml` |
| Source files under `src/` stay within line limit with zero static exemptions | `scripts/check-file-size.mjs` | `tests/file-size-limit.test.cjs` |
| Required PR status checks cannot deadlock behind narrow workflow `paths:` filters | `.github/workflows/dependabot-lane.yml` | `tests/workflow-path-filters.test.cjs` |
| One AI model per class across pickers and saved preferences; replace old picks together | `src/lib/aiModelOptions.ts` | `tests/model-class-unique.test.cjs` |
