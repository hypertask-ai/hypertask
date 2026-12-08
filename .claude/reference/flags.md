# Flag-release detail

Read [Feature flags](#feature-flags-for-new-user-facing-behavior) and verify-hypertask Released flags for defaults, exceptions, cleanup and emergency flag-off. Flags are opt-in: routine changes ship directly, and a flag is mandatory only for high-risk money, access, permanent deletion, customer email, or root layout hydration paths (`src/lib/firstScreen/*`, `src/utils/Providers.tsx`). The downward flag ceiling stays enforced. Test click removed (Valentin 2026-10-21); safety is flags, revert, live QA after release and the YPER4-550 screenshot check. New or changed high-risk metadata requires `harmEvidence: { harm, scenario }`: `charge` for money, `private-data-exposure` or `auth-bypass` for access, `permanent-deletion` for data-deletion, or `customer-email`. The nonblank scenario describes concrete harm; reviewers verify it because the check cannot prove a claim. Untouched legacy risk metadata remains valid. Owner-scoped agent actions and ordinary AI usage alone are not lasting harm. Safe nonvisual changes go to Everyone; visual changes require independent design QA first. Money approval remains mandatory.

## Shapes accepted by feature-flag-gate

The trusted gate starts from a live ticket-specific branch. Coverage follows that file’s imports through changed UI files, recursively. It does not flow back from an imported hook to its consuming component. A gated API route can also cover changed UI files that reference it through that import tree. Arbitrary context data flow is not proof. Gate the actual behavior; an unused flag read does not count. Server authorization still needs its own flag check.

These examples use the synthetic `OTHER_FLAG` from the gate tests. Replace it with your ticket's real flag constant. `Row`, `items`, `remove`, and `subscribe` represent existing app code, not new shared controls. Tests run these exact examples through `.github/scripts/feature-flag-gate.mjs`.

### Props: branch in the live component

A conditional callback prop counts when the flag branch is inside the live component. When Off, the existing row remains without its new action. The same expression inside an untracked `.map()` callback does not count.

```tsx flag-gate:prop
import { useFlag } from "@/hooks/useFlag";
import { OTHER_FLAG } from "@/lib/flags/keys";

declare function Row(props: { onDelete?: () => void }): JSX.Element;
declare function remove(): void;

export function Widget() {
  const enabled = useFlag(OTHER_FLAG);
  return <Row onDelete={enabled ? remove : undefined} />;
}
```

A flag check inside a named handler also counts when a live JSX attribute references that handler. A function child of a consumed custom component also counts, including nested render children. Discarded JSX, unreachable callbacks, intrinsic-element function children, and shadowed flag bindings do not count. An unused handler does not count. This protects the action, not the visibility of its control.

Changed exported components can reach their gate through private components and helpers in the same file. Unchanged sibling exports need no new ticket gate. Changed ungated sibling exports still block the file; a gate in an unrelated export does not cover them.

### Effects: select the callback, not the hook

The gate does not treat a branch hidden inside a `useEffect` callback as a live flag branch. Select the callback at the component's top level. Call `useEffect` unconditionally, keep its dependencies complete, and retain subscription cleanup.

```tsx flag-gate:effect
import { useEffect } from "react";
import { useFlag } from "@/hooks/useFlag";
import { OTHER_FLAG } from "@/lib/flags/keys";

declare function subscribe(): () => void;

export function Widget() {
  const enabled = useFlag(OTHER_FLAG);
  useEffect(enabled ? () => subscribe() : () => {}, [enabled]);
  return <div />;
}
```

### Mapped rows: keep the branch in the live component

An inline `.map()` callback is not a tracked live function. Build the rows with a loop so the flag branch remains inside the exported component. Off still renders every existing row, without the new action. Read the flag once, outside the loop.

```tsx flag-gate:rows
import { useFlag } from "@/hooks/useFlag";
import { OTHER_FLAG } from "@/lib/flags/keys";

declare const items: { id: string; title: string }[];
declare function remove(id: string): void;

export function Widget() {
  const enabled = useFlag(OTHER_FLAG);
  const rows = [];
  for (const item of items) {
    rows.push(
      <div key={item.id}>
        {item.title}
        {enabled && <button onClick={() => remove(item.id)}>Delete</button>}
      </div>,
    );
  }
  return <>{rows}</>;
}
```

For a cross-file hook or context change, a gate inside the hook alone does not cover its changed consumer. Put the branch around the consumer's new behavior; its changed imports then receive coverage. Keep any independent hook behavior gated too. Do not move a hook into a condition or add a flag read unrelated to the changed behavior just to satisfy CI.

Run `npm run test:file -- tests/feature-flag-gate.test.cjs` on an allowed development host. On the VPS, use the PR's hosted CI result. The `documented flag-gate shapes` tests check these examples, their ungated variants, and the unsupported mapped-prop, effect, and map callback shapes. Mechanical acceptance does not replace flag-on and flag-off behavior tests.

## Feature flags for new user-facing behavior
Ordinary bug fixes that restore intended behavior need no feature flag; git revert is the rollback path. Use one ticket-specific flag for new features, deliberate behavior/design changes, visible UI changes, and high-risk bug fixes. A bug fix restores intended behavior; showing existing UI in new places or to more people is new behavior, including in `[BUGFIX]` and `[INFRA]` PRs. Review the diff, not just its title. Add one client-safe definition file and its own tests; never edit shared registry lists or commit generated indexes. Follow [the registry reference](../../docs/feature-flags.md). Keep `kind` honest: feature, improvement, or internal; `kind: "bugfix"` is only for existing flags and high-risk bug fixes. New high-risk bug fixes require `releaseRisk.highRisk` and `defaultMode: "OWNER_AND_QA"`. New feature and improvement flags use `defaultMode: "EVERYONE"` unless internal, high-risk, or visible UI; those use `defaultMode: "OWNER_AND_QA"`. Visible UI widens through the flag-switch path only after independent visual QA on the live app; `feature-flag-gate` and `ai-review` accept Owner + QA when the flag gates changed UI (HYCI-140, HYCI-171). Existing flags keep their modes. `releaseRisk.highRisk` names `money` (charges), `access` (private data exposure or authorization bypass), `data-deletion` (permanent deletion), or `customer-email`. These require Owner + QA, independent model review (Fable in CLAUDE mode, Codex gpt-6.1-sol in CODEX mode), and one HT Product Lead check before asking Valentin for release approval. If uncertain, ask that model and HT Product Lead; never omit risk to obtain Everyone. Only Valentin’s explicit request permits `defaultMode: "OWNER_ONLY"` with `releaseRisk.ownerRequest: { quote: "<his exact request>", ticketUrl: "<ticket link>" }`: a nonblank quote and URL matching `^https://app\.hypertask\.ai/detail/project-\d+/\d+$`. This permits only Owner only, not Owner + QA or Off, and never waives high-risk metadata. Saved-data, security, and crash fixes are exempt only if they restore intended behavior without visible UI changes or high-risk changes. Other exemptions are identical-output performance work, dependencies, CI, spelling, small reversible `[POLISH]` and `[CLEANUP]` changes, and **AI CHAT 💬** tickets. `[SPEED]`, `[COST]`, `[POLISH]` and `[CLEANUP]` never waive layout hydration files (`src/lib/firstScreen/*`, `src/utils/Providers.tsx`), widened UI exposure, the 150-line UI budget, or money, access, permanent deletion and customer email code. Same-provider model replacements with unchanged slots, plan gating, and fallback are dependency updates. Infra/plumbing, including the Agent Kit, has no product flag; product-visible work discovered on board 11514 needs a linked board-15 ticket and its flag. Urgency, legal, privacy, and compliance are not exemptions; urgent or explicitly requested work may reach Everyone at once through a `Question: Switch <flag-key> to Everyone?` thumbs up, keeping `kind` honest (YPER4-418, YPER4-419).

No feature ships Off. The flag count only falls: `.github/scripts/feature-flag-ceiling.json` holds `maxFlags` (374 today), any PR that pushes `src/lib/flags/definitions/` above it fails with the count and how many expired flags to retire first, `maxFlags` cannot rise or lose the file, and retiring below the ceiling passes so a sweep can lower it in the same PR. Merge releases a new flag in its declared default mode; never ask Valentin to turn it on for himself and QA. Existing switches require human approval except Option 1 AI auto-release below. A flag an agent turned Off returns to Owner + QA on `ht-flag set KEY owner-qa --reason <link to the agent comment that explains the Off>` when flag history shows an agent, not Valentin, set that Off and that agent wrote the linked comment; Valentin's own Off still needs his yes, and no agent path reaches Everyone from Off (HTPR-9692). Gate protected behavior on the server: a hidden client control is not authorization, and API-only changes still need semantic flag review outside the mechanical gate. Visible UI, minor or major, needs no pre-build wireframe sign-off and never waits in **UX Sign-off** before code (Valentin, 2026-12-02). Build it behind its ticket-specific `OWNER_AND_QA` flag, checked by `feature-flag-gate`. When it is live for Owner + QA, the ticket comment gives the flag link, live verification screenshots, what changed, what Valentin should look at, and any new component the change adds. Widening to Everyone still needs independent visual QA and either his yes or eligible Option 1 evidence. Mechanical BUGFIX/INFRA/REFACTOR exemptions are bounded heuristics, not permission to omit a required flag: owner review still applies. Never retitle a PR or weaken a check to pass it; see the gate implementation for syntax and thresholds. When flagged behavior fails, a flag-owner write/admin agent holds it at Owner + QA with a failure reason first, then repairs. Runners never switch a flag Off; Off is Valentin’s own emergency safety switch after failed live QA. This includes high-risk and bugfix flags; never re-enable automatically after a hold. After release, post the dedicated flag link, key, purpose, and required Valentin mention on the ticket; keep the link in its description. Done requires live QA passing in the declared mode; never park a ticket in Valentin Review to request release permission. Feature-flag-removals cron files up to 10 cleanup tickets daily after 7 days for bugfixes, otherwise 14; money/access/deletion stay 14. It never switches flags.

Option 1 (Valentin, 2026-12-03): `PATCH /api/mcp/flags` accepts `qaPass: "<exact ticket comment URL>"` instead of other evidence.
Only classified `none`/`small`, non-high-risk flags already at Owner + QA may reach Everyone from an unedited live QA pass.
Blocked/waiting tickets, later flag changes, later owner comments other than clear yes, failures, holds, and switch questions require human approval; Off, Owner-only, and major new flags never qualify.
