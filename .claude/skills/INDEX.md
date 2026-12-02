# Skills for Valentin's Claude Code sessions

**Runner browser policy.** A runner (any session not named HT Product Lead) never opens pages in Valentin's browser: no `zsb` navigate/open/activate. Links to tickets, pages, reports and wireframes go in ticket comments only. Browser QA and checks use headless Playwright with QA account 985, following `verify-hypertask`, never his browser. Only the session he talks to (HT Product Lead) opens a page for him, and only when it mentions that page to him in chat. (Valentin, 2026-10-12): "i never look a the runner sessoins they don't need to do that i reply to ticket in the inbox and via you thats it" and "but should the even try to open pages?"

Together these skills, their scripts, the hooks and the rule files (CLAUDE.md, AGENTS.md) are the **Agent Kit**: how every Hypertask session works (Valentin, 2026-10-02). It lives in this repo, next to the code it works on. Changes to it are tickets on the Fleet CI & Infra board (project 11514) and PRs, like any other change. (Not to be confused with Product Bot, the retired farm agent.)

These skills are for an interactive session started with `/ship`. One session takes one ticket from the fix through the production check. Board writes go through `vcc` as the chat's own login (`ship-identity` resolves it; a chat with no login of its own is refused). Reads go through the plain `hypertask` CLI.

Read the "when to load" column, open that SKILL.md, and follow it, including its scripts. Paths are repo-relative from the repo root.

## Skills

| Skill | When to load (/ship step) | Path |
|---|---|---|
| ship | Start of every session (`/ship <ticket>`): the map of steps, the proof checklist, the merge and Done block | .claude/skills/ship/SKILL.md |
| maintain-verification-skill | Weekly source-only timer and GitHub feature-map check; runner-owned live QA (pstack by Lauren Tan, MIT) | .claude/skills/maintain-verification-skill/SKILL.md |
| formal-verification | Seat-billing or webhook retry code changed, before opening the PR: TLC model checks for money and retry state machines | .claude/skills/formal-verification/SKILL.md |
| scriptify | Weekly routine discovery, deterministic scripts and runner handoff | .claude/skills/scriptify/SKILL.md |
| update-ai-models | Model-watch tickets or catalog refresh: automatic existing-class OpenAI/Anthropic updates, new-class approval and premium holds | .claude/skills/update-ai-models/SKILL.md |
| setup-runner | `/setup-runner [number]` in a fresh session: set up its runner login and identity, then follow /ship without a ticket | .claude/skills/setup-runner/SKILL.md |
| clean-up | After Done (from /ship), or by hand with `/clean-up`: removes this session's own finished worktrees and branches | .claude/skills/clean-up/SKILL.md |
| reflect | Last /ship step, once after the last ticket's Clean up: three reviewers and a synthesizer turn this session's lessons into proposed repo skill edits for HT Product Lead to approve (pstack by Lauren Tan, MIT) | .claude/skills/reflect/SKILL.md |
| drain-board | `/drain-board <board>`: works every open ticket on a board until each is Done or waiting on Valentin, one ledger gate per ticket | .claude/skills/drain-board/SKILL.md |
| vcc | Claim, board writes, merge, deploy watch, report | .claude/skills/vcc/SKILL.md |
| wireframe | New or changed visible UI, except a `[BUGFIX]` restoring intended behaviour or reused UI with no new `src/components/` file, before code: full-app base kit on hypertask.app, clickable link and PNGs, one Question, UX Sign-off, Valentin's yes (Valentin, 2026-10-10) | .claude/skills/wireframe/SKILL.md |
| reuse-existing-ui | Before UI code | .claude/skills/reuse-existing-ui/SKILL.md |
| fix-bug | The fix, when it restores behaviour that used to work | .claude/skills/fix-bug/SKILL.md |
| fix-slow-page | The fix, for a speed ticket: reproduce, trace, smallest fix, before/after proof | .claude/skills/fix-slow-page/SKILL.md |
| speed-analyst | SPEED RUNNER only: takes speed work only, reads daily measurements, investigates one bottleneck, updates its playbook and researches performance weekly | .claude/skills/speed-analyst/SKILL.md |
| ship-feature-behind-flag | The fix, when it adds behaviour the user has not seen | .claude/skills/ship-feature-behind-flag/SKILL.md |
| interrogate | Before coding, only for `valentin-review`: money, login and access, security, data that cannot be undone, approval readers and merge or release gates; never for ordinary `ai-review` | .claude/skills/interrogate/SKILL.md |
| blast-radius | Before the PR for anything outside the usual lane | .claude/skills/blast-radius/SKILL.md |
| simplify-before-pr | Before the PR | .claude/skills/simplify-before-pr/SKILL.md |
| principle-test-behavior-not-implementation | Before the PR, inside simplify-before-pr: every new or changed test must fail if its imports returned `undefined` (pstack by Lauren Tan, MIT) | .claude/skills/principle-test-behavior-not-implementation/SKILL.md |
| no-comments | Before the PR, inside simplify-before-pr: Comment Sicko (`.claude/agents/comment-sicko.md`) on the PR diff kills comments, lint and TypeScript suppressions and workaround code, also outside `src/` (pstack by Lauren Tan, MIT) | .claude/skills/no-comments/SKILL.md |
| design-compliance | Before the PR (UI) | .claude/skills/design-compliance/SKILL.md |
| update-docs | Before the PR (user-visible change) | .claude/skills/update-docs/SKILL.md |
| verify-on-phone | Retired name: load verify-hypertask for the pre-PR 390x844 shot. The retired file at `.claude/skills/verify-on-phone/SKILL.md` is not an entry point | .claude/skills/verify-hypertask/SKILL.md |
| verify-visual | Retired name: load verify-hypertask for the Visual Regression result before a UI merge. The retired file at `.claude/skills/verify-visual/SKILL.md` is not an entry point | .claude/skills/verify-hypertask/SKILL.md |
| verify-qa | Retired name: load verify-hypertask for the production proof after deploy. The retired file at `.claude/skills/verify-qa/SKILL.md` is not an entry point | .claude/skills/verify-hypertask/SKILL.md |
| verify-design | Retired name: load verify-hypertask for design QA on design-pass, Figma and visible UI tickets. The retired file at `.claude/skills/verify-design/SKILL.md` is not an entry point | .claude/skills/verify-hypertask/SKILL.md |
| figma-design | Before any Figma mockup, wireframe, icon, design system or design hand-off: connect through the claude.ai Figma connector, work in Yeo UX, rebuild real captures, keep each app's design system page current | .claude/skills/figma-design/SKILL.md |
| artifact-wireframe | Any wireframe or redesign shown as a clickable claude.ai Artifact: one self-contained HTML file, republished to the same link per change, with light and dark QA | .claude/skills/artifact-wireframe/SKILL.md |
| design-lead | A manager session told it is the design lead: audit the live app, file design problem tickets, prepare wireframes for Valentin's sign-off, review UI PRs Before / After / Why. Never codes | .claude/skills/design-lead/SKILL.md |
| verify-hypertask | The one verification skill: local before the PR (390x844 shot), Visual Regression before a UI merge, production after deploy, design QA against the ticket frame | .claude/skills/verify-hypertask/SKILL.md |

Performance reviews use the official shared pstack installation, not repository copies. Before reporting measurements, load `~/.agents/skills/principle-explain-the-number/SKILL.md` and `~/.agents/skills/benchmark-checklist/SKILL.md`. Install or repair pstack from its official source if either path is missing; never copy its contents into this repository.

Design work uses `figma-design` and `artifact-wireframe` in this repo's `.claude/skills/`. A design lead session loads `design-lead`, which points at both. When a change touches auth, billing, or user data, `fix-bug` also reads `.claude/skills/fix-bug/reference/security-findings.md`.

`wireframe` is required before new or changed visible UI code, except a `[BUGFIX]` restoring intended behaviour: build options from the live app (Ctrl+K for menus, no invented UI), publish a clickable link, then move to **UX Sign-off** (board 15 column 22502). The last comment has the wireframe link, `New elements: <ComponentName>, ...`, and one yes/no `Question:` @mentioning Valentin. Wait for his yes before code; every new component file still needs his yes naming it, including in a `[BUGFIX]`. Reused UI with no new `src/components/` file (such as a keyboard shortcut or a hint in an existing screen) needs no wireframe and never moves to **UX Sign-off**; it ships behind its ticket flag (YPER4-627). The `ux-signoff` check enforces this (Valentin, 2026-10-10).

## The flag rule

A real bug fix restores behaviour that used to work or was clearly intended.
Bug fixes ship behind a ticket-named flag with `kind: "bugfix"`, on for Everyone by default (Valentin, 2026-10-06). Fixes to saved data, security and crashes keep shipping with no flag. Bugfix flags get cleanup after 7 days on Everyone; money, access and data-deletion flags stay at 14 days. The daily cron at `/api/cron/feature-flag-removals` files the removal ticket and does not switch the flag. New feature and improvement flags set `defaultMode: "EVERYONE"` in their definition file unless `releaseRisk.highRisk` is set (`money`, `access`, `data-deletion`, `customer-email`) or kind is `internal`; existing flags keep their current mode (Valentin, 2026-10-20, HTPR-7389). A `[BUGFIX]` title is only a hint to the mechanical gate: the
reviewer decides from the diff whether this is truly a fix. New visible
behaviour dressed as a fix still needs a flag. (Matches `fix-bug/SKILL.md`.)
