# Hypertask agent map

Ship lane: protected

Start with `/ship` and the [skills index](.claude/skills/INDEX.md).
Prove app behavior with [verify-hypertask](.claude/skills/verify-hypertask/SKILL.md).
Load each skill at its step.
Read references before acting.
Command paths are repo-relative.

Shared house rules govern; [HT Product Lead](.claude/agents/product-lead.md) and [Poteto Advisor](.claude/agents/poteto-advisor.md) keep their references.

## Always

- Board reads use `hypertask`; writes use `vcc`.
- Check `ship-identity` before writing. Never copy credentials.
- Never access ticket content through database tools.
- Claim before investigating or coding. Respect active claims.
- Add only your agent. Preserve human assignees.
- Branch from `origin/production`; target `production`.
- One ticket, one PR. Leave auto-merge off.
- Name the PR author family: a bare `Author-Model:` line or a matching commit trailer.
- Never stash or discard another session's changes.
- Never use the archived `hypertask-ai/hypertasks` repository.
- Verify the successful production deployment and live behavior before Done.
- Clean only your own finished worktree and branch.
- No explanatory code comments. Express intent in code.
- Create AI provider clients only in `src/app/api/ai/_lib/aiFunding.ts`.
- Agent and person ids stay distinct in assign, mention and lifecycle code.
- Trashed rows never show in a read; only trash and restore reads spread `anyStatus`.
- A ticket number never changes after creation.
- Feature flags are opt-in: new money or customer-email changes, and major new visible UI features, default to an Owner + QA flag; routine bugfixes, access hardening, data-deletion fixes, speed optimizations and small UI tweaks ship to Everyone; high-risk paths and root hydration changes still require a flag.
- Any active Valentin-owned manager session executes his direct chat flag switch (including Off) immediately with no extra confirmation; runners never switch Off without his approval; failures hold at Owner + QA.
- Hypertask board: 15 (https://app.hypertask.ai/project?id=15).
- Agent work runs on subscriptions; pay-per-use AI APIs need Valentin's yes; monthly free Anthropic and Google API gifts are client-only.
- Never re-ask a settled policy decision in .claude/reference/settled-decisions.json (Option 1 AI auto-release and 400-line flag-deletion cap exemption are live).
- Every action and picker belongs in the Ctrl+K menu or existing modals, never popover or dropdown menus.

Enforcement: [rule checks](.claude/reference/rule-checks.md).

[Feature flag shapes](.claude/reference/flags.md#shapes-accepted-by-feature-flag-gate) govern what the flag gate accepts.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
