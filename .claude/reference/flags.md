# Flag-release detail

Read [Feature flags](#feature-flags-for-new-user-facing-behavior) and verify-hypertask Released flags for defaults, exceptions, cleanup and emergency flag-off. Test click removed (Valentin 2026-10-21); safety is flags, revert, live QA after release and the YPER4-550 screenshot check. New or changed high-risk metadata requires `harmEvidence: { harm, scenario }`: `charge` for money, `private-data-exposure` or `auth-bypass` for access, `permanent-deletion` for data-deletion, or `customer-email`. The nonblank scenario describes concrete harm; reviewers verify it because the check cannot prove a claim. Untouched legacy risk metadata remains valid. Owner-scoped agent actions and ordinary AI usage alone are not lasting harm. Safe nonvisual changes go to Everyone; visual changes require independent design QA first. Money approval remains mandatory. The `ux-signoff` status runs hourly and by manual dispatch, not on every push (HTPR-9450). The `ux-signoff` gate accepts `https://hypertask.app/wireframes/<id>` and nothing else. Comments posted from 2026-11-23T00:00:00Z onward that link `https://hypertask.app/explorations/<id>` or `https://claude.ai/artifact/<id>` are not wireframe evidence; approvals recorded before that cutover still count (Valentin, 2026-11-23: prototypes outside the wireframe gate bypassed the design-system and live-capture checks). `wireframe publish` also refuses a page whose fonts, colours, sizes or radii fall outside the app's own tokens, and refuses unless the folder holds live captures of the changed screen at 390x844 and 1440x900 in Porcelain, Graphite, AMOLED and Dia, shown in a Today section. It checks each ticket thread separately: the wireframe and approval must be on the same ticket. Only Valentin’s own human account approves (including “agree”, “agreed” / “Agree to ux though”); agent-authored quotes do not count, and rejection words such as “no”, “not”, “but”, “change” and “instead” still win, so a mixed answer such as “Agreed but ... pls create a new ticket” needs his 👍 on a wireframe or Question comment (YPER4-593: text alone cannot tell a deferred request from a change to this design). Parent lookup uses `/api/mcp/tasks?ticket_number=…` → `parent_task.ticketNumber`, never an inferred ticket number. His own 👍 or ✅ also approves an agent comment starting `Question:` posted after the newest wireframe comment, when the reaction is newer than the Question's last edit, the Question has a `Yes:` line, links the current wireframe or that wireframe's comment (`#comment-<id>`), and its question line is exactly `May <slice> ship with the new parts named here: <Name>, <Name>?` naming every new component the PR adds (no negative, test-only or deferring words in `<slice>`); such a Question approves those names, and `New elements:` names from earlier comments with the same wireframe link carry over (YPER4-591). His 👍 on an earlier agent comment with the same wireframe link still approves after later agent notes that only repeat the link, until a newer same-link comment asks again with `New elements:` or `Question:`, or his newest verdict after that comment is a no (HTPR-9793). Reactions by agents acting as him never count.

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
Use one ticket-specific flag for new features, deliberate behavior/design changes, and ordinary bug fixes. A bug fix restores intended behavior; showing existing UI in new places or to more people is new behavior, including in `[BUGFIX]` and `[INFRA]` PRs. Review the diff, not just its title. Add one client-safe definition file and its own tests; never edit shared registry lists or commit generated indexes. Follow [the registry reference](../../docs/feature-flags.md). Keep `kind` honest: feature, improvement, bugfix, or internal. New feature, improvement, and bugfix flags use `defaultMode: "EVERYONE"` unless internal, high-risk, or visible UI under design review; those use `defaultMode: "OWNER_AND_QA"`. Design-reviewed UI widens through the flag-switch path only after independent side-by-side Figma QA; `feature-flag-gate` and `ai-review` accept Owner + QA when the flag gates changed UI (HYCI-140, HYCI-171). Existing flags keep their modes. `releaseRisk.highRisk` names `money` (charges), `access` (private data exposure or authorization bypass), `data-deletion` (permanent deletion), or `customer-email`. These require Owner + QA, independent model review (Fable in CLAUDE mode, Codex gpt-6.1-sol in CODEX mode), and one HT Product Lead check before asking Valentin for release approval. If uncertain, ask that model and HT Product Lead; never omit risk to obtain Everyone. Only Valentin’s explicit request permits `defaultMode: "OWNER_ONLY"` with `releaseRisk.ownerRequest: { quote: "<his exact request>", ticketUrl: "<ticket link>" }`: a nonblank quote and URL matching `^https://app\.hypertask\.ai/detail/project-\d+/\d+$`. This permits only Owner only, not Owner + QA or Off, and never waives high-risk metadata. Saved-data, security, and crash fixes need no bugfix flag. Other exemptions are identical-output performance work, dependencies, CI, spelling, and **AI CHAT 💬** tickets. Same-provider model replacements with unchanged slots, plan gating, and fallback are dependency updates. Infra/plumbing, including the Agent Kit, has no product flag; product-visible work discovered on board 11514 needs a linked board-15 ticket and its flag. Urgency, legal, privacy, and compliance are not exemptions; urgent or explicitly requested work may reach Everyone at once through a `Question: Switch <flag-key> to Everyone?` thumbs up, keeping `kind` honest (YPER4-418, YPER4-419).

No feature ships Off. Merge releases a new flag in its declared default mode; never ask Valentin to turn it on for himself and QA. Only widening Owner + QA to Everyone is a release question. Existing switches follow /ship approval rules and require his thumbs up. A flag an agent turned Off returns to Owner + QA on `ht-flag set KEY owner-qa --reason <link to the agent comment that explains the Off>` when flag history shows an agent, not Valentin, set that Off and that agent wrote the linked comment; Valentin's own Off still needs his yes, and no agent path reaches Everyone from Off (HTPR-9692). Gate protected behavior on the server: a hidden client control is not authorization, and API-only changes still need semantic flag review outside the mechanical gate. New or changed visible UI needs Valentin’s yes on a clickable wireframe on its ticket or direct parent before code: load `wireframe`, then move to **UX Sign-off** (board 15 column 22502). Exceptions are provable flag-removal-only diffs deleting definitions whose trusted production modes are `EVERYONE` while retaining exactly the flag-on UI, `[BUGFIX]` restoring intended behavior, and reused UI with no new `src/components/` file. New visible UI still needs sign-off; every new component file needs his yes naming it, even for bug fixes. Reused UI ships behind its ticket flag, checked by `feature-flag-gate`; follow current house rules for Figma proposals. `ux-signoff` is advisory plus owner policy. Mechanical BUGFIX/INFRA/REFACTOR exemptions are bounded heuristics, not permission to omit a required flag: owner review still applies. Never retitle a PR or weaken a check to pass it; see the gate implementation for syntax and thresholds. When flagged behavior fails, a flag-owner write/admin agent holds it at Owner + QA with a failure reason first, then repairs. Runners never switch a flag Off; Off is Valentin’s own emergency safety switch after failed live QA. This includes high-risk and bugfix flags; never re-enable automatically after a hold. After release, post the dedicated flag link, key, purpose, and required Valentin mention on the ticket; keep the link in its description. Done requires live QA passing in the declared mode; never park a ticket in Valentin Review to request release permission. Feature-flag-removals cron files up to 10 cleanup tickets daily after 7 days for bugfixes, otherwise 14; money/access/deletion stay 14. It never switches flags.
