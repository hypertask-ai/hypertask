# Themes

## Sub-features

- `icon-source` Icon source.
- `settings-screen` `/settings` is the Settings screen. With no section it opens General. Appearance is the Profile item on this screen.
- `theme-choices` Desktop Appearance (`src/components/Modals/Settings/AppearanceSection.tsx`) and Ctrl+K (`src/components/commands.tsx`) offer the same always-on themes. `src/lib/ai/settings/actions.ts` rejects the Material theme on the server, `src/lib/contexts/ThemeListener.tsx` resolves a saved Material preference to the system theme, and `src/lib/firstScreen/layoutFlags.ts` reports Material as off on the first paint (`htpr-7328-rounded-theme` retired; Material removed).
- `appearance-heading-once` Desktop Appearance shows the word Appearance once, at the top of the page, and not again on the card above the theme list. Phone still shows it on the card (`htpr-7870-appearance-heading-once` retired; always on).
- `amoled-toggle` A settings switch that is on uses the AMOLED primary, hsl(222 9% 46%), instead of green. The custom fields switch in `src/components/Modals/CustomField/ManageCustomFieldsModal.tsx` matches the settings switches. The off position and every other theme stay unchanged.
- `steady-chrome` Task row times, tab and split counts, phone board counts and AI chat times use same-width digits. `src/app/archived` reserves four digits for each archive tab count. `src/components/AI_CHAT` keeps the phone composer action row 44px tall while its controls load. `src/components/Common` gives the 52px chat attachment thumbnail fixed `width` and `height` and uses same-width digits in task rows and My Tasks tab counts. `src/components/notifications` uses same-width digits in inbox split counts. `src/components/Global` gives phone board picker counts a two-digit width so 9 to 10 does not shift the row. `src/components/PageComponents` reserves the ticket reactions row so the sub-task row and composer stay put.

## How to get to it (user POV)

- Open `/settings`. The screen title is Settings and the first section is General. Choose Appearance under Profile. The theme list is on that page.
- Settings → Appearance: use the existing theme picker.
- Ctrl+K: search for the theme name, then press Enter.
- QA 985 uses `~/.config/hypertask-videos/storageState-qa.json`.
- QA Sandbox: `/project-7049`; open one existing task from a card. Also check `/inbox`.

## Driving it with agent-browser

**Preview check (plain account / isolated preview):** `htpr-8054-graphite-2` is `OWNER_AND_QA` (`e2e/smoke/flag-modes/htpr-8054-graphite-2.json`), so isolated previews and plain accounts hide `Graphite 2`. On `/settings/appearance`, click an always-on theme (`Dark · Graphite`, `Light · Porcelain`, `OLED black · AMOLED`, or `Paper · Dia`) and verify `html[data-theme]` survives reload; never click `Graphite 2` in isolated preview.

1. Pick an always-on theme (`Dark · Graphite`, `Light · Porcelain`, `OLED black · AMOLED`, or `Paper · Dia`) in Appearance, then reload. Confirm the `theme` cookie and `html[data-theme]` retain the chosen value (for example `graphite`). On QA 985 / owner accounts where `htpr-8054-graphite-2` is on, also pick `Graphite 2` and confirm `graphite-2`.
2. Switch themes using Ctrl+K (for example `Dark · Graphite` or `Light · Porcelain`; plus `Graphite 2` on Owner + QA). Check both routes select the same saved preference.
3. Inspect Inbox, Kanban and Task at 1440×900 and 390×844. Graphite 2 has page/sidebar/panels `#17181b`, cards/property rail `#1f2125`, hover `#26282d`, borders `#2a2c31`, text `#ececed`, secondary `#9a9ca1`, quiet labels `#6c6f74`.
4. Task title is 24px/600; description headings are the standard 16px. Property labels are weight 400 and rows have 16px gaps. IBM Plex Sans stays the font. Tags are unfilled and grey.
5. Expand and collapse the desktop rail. Every visible rail glyph is Iconoir; other themes retain their original icons.
6. Repeat the four existing themes, desktop and phone. Compare palette and typography against before-change captures. Nothing is removed, hidden or moved by the new theme.
7. With `htpr-8054-graphite-2` off, both pickers hide Graphite 2. A saved Graphite 2 cookie resolves to the system theme without being overwritten. Do not switch production flags for this test; cover the off path in the focused theme tests and record the live mode.
8. On `/settings`, confirm the page title is Settings and the open section is General. Choose Appearance. On desktop, Material (follows device) is absent from the list and from Ctrl+K. A saved Material theme (`src/hooks/MultiPages/HTC/useDarkMode.tsx`, `src/app/layout.tsx`) resolves to the system theme on load.
9. Desktop Appearance shows the word Appearance once at the top; at 390x844 the card above the list still says Appearance (`htpr-7870-appearance-heading-once` retired; always on).
10. In AMOLED, turn on an existing settings switch only if one is already on, or read a switch that is already on. The on track is the inner span of the switch: `[role=switch][aria-checked=true] > span`. The on track uses hsl(222 9% 46%), which computes to `rgb(107, 113, 128)`. The custom fields switch in `src/components/Modals/CustomField/ManageCustomFieldsModal.tsx` uses the same on track colour. Porcelain, Graphite, and Dia keep the green on track. Restore the theme cookie when finished.
11. Probe an inbox split count and a task row time for `font-variant-numeric: tabular-nums`. On a slow network at 390x844, load `/chat`, `/archived` and a ticket with reactions: the composer, the archive tabs and the sub-task row do not move once painted.

Live modes: `htpr-8054-graphite-2` defines `defaultMode: "EVERYONE"` in code while `e2e/smoke/flag-modes/htpr-8054-graphite-2.json` pins it to `OWNER_AND_QA` in isolated preview,
`htpr-7870-appearance-heading-once` retired (always on),
`htpr-7328-rounded-theme` retired (Material removed).

```bash
ht-verify open /settings/appearance --wait body
# title Settings; sidebar Profile > Appearance; always-on list: Follow system, Light · Porcelain,
# Dark · Graphite, OLED black · AMOLED, Paper · Dia. Graphite 2 appears only for Owner + QA; Material is retired.
ht-verify click 'text="Dark · Graphite"'
ht-verify probe html --attr data-theme          # graphite
ht-verify probe --cookie theme                   # graphite (read after a reload; see gotcha)
ht-verify open /settings/appearance --wait body  # reload
ht-verify probe html --attr data-theme          # still graphite
ht-verify press Control+k --wait 900
ht-verify probe "input:focus" --attr placeholder # "Type a command or search"
ht-verify fill "input:focus" Porcelain           # RESULTS: Light · Porcelain
ht-verify press Enter --wait 1500                # data-theme porcelain
ht-verify open /settings/notifications --wait "[role=switch][aria-checked=true]"
ht-verify probe "[role=switch][aria-checked=true] > span" --style background-color   # amoled: rgb(107, 113, 128)
ht-verify shot https://app.hypertask.ai/settings/appearance --out appearance-390x844.png --viewport 390x844
```

Clicking through Appearance changes `html[data-theme]` and writes the `theme`
cookie in the same context; the value survives a reload. A fresh context
(the QA state without the cookie) resolves to Porcelain. The session's cookies
are never written back to the state file, so there is nothing to restore there.
Palette focus matters: press Escape and click a neutral label before Ctrl+K,
or the settings page's own Search settings input keeps focus.

### Hands-free drive on production

```bash
node .claude/skills/verify-qa/scripts/feature-map-drive.mjs themes --dir /tmp/feature-map-drive
```

Prints `PASS` or `FAIL` per step, writes `result.json` and screenshots into `--dir`, and ends with
`themes ok`. It refuses any base except `https://app.hypertask.ai`, uses the `qa-login` identities,
creates only fixtures its own cleanup removes, and never prints a cookie, token or email address.

## Gotchas

- Client hydration replaces the server-selected theme before flags load.
- A removed theme class lingers after switching.
- A saved theme reverts on reload or flashes the system palette.
- New CSS leaks into Graphite or Porcelain.
- Mobile first-screen preferences reject a newly supported theme.
- Material is expected on the phone, or a saved Material choice is left in place after the check, after `htpr-7328-rounded-theme` retired.
- Reading the on-track colour from the switch button returns `rgba(0, 0, 0, 0)`: the visible track is the button's inner span.
- `ht-verify probe --cookie theme` straight after a pick has reported the cookie absent while `html[data-theme]` already changed; reload the page and probe again before calling the cookie wrong.
- Desktop Appearance still shows Appearance on the card above the theme list (`htpr-7870-appearance-heading-once` retired; always on).
- Clicking `Graphite 2` in isolated preview or on a plain account fails because `htpr-8054-graphite-2` is `OWNER_AND_QA` and hides that option.
- An AMOLED settings switch or the custom fields switch that is on does not take the AMOLED primary.
- A count or time still changes width, or the archive tabs, phone chat composer or ticket sub-task row jump while loading.

### What proof to collect

Capture all five themes at both sizes, the three affected surfaces, selection/reload video, exact computed colours and type, old-theme before/after comparisons, and the core inbox cycle. Use actual picker clicks, not only injected cookies.

### Cleanup

Use existing sandbox tasks read-only. Restore the QA browser's original theme cookie; do not change global flags or other people's saved data.

### Icon source

New shared glyphs use the official Iconoir 7.11.0 regular SVG paths (MIT, Luca Burgio). See `licenses/Iconoir.txt`.
