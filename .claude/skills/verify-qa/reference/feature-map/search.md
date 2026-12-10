# Search autocomplete

Ticket: https://app.hypertask.ai/detail/project-15/6688
Autocomplete is always available; its rollout switch has been removed. No new endpoint or permission is added: entity values use the existing access-scoped `/api/search/values` route; statuses, dates and `has:` values are local suggestions for already supported server filters.

Commenter search is on for everyone (no feature flag): with search layout on, pick `commenter:@alex` for an exact person or type a name/email using permanent fuzzy-person matching; results show that person’s newest matching comment and open at it, text matches only their comments, and `-commenter:` excludes their tickets without exposing inaccessible boards.
Fuzzy-person search is permanent for everyone: typed `from:`/`assignee:` names or emails match every case/accent-insensitive substring in accessible requested boards; numeric chips stay exact and negation excludes all matches.

## Sub-features

- `search-main-landmark` `/search` exposes one main landmark, with a visually hidden h1 reading Search above the input, and its split counts use fixed-width digits. The screen shell is `src/app/search/SearchComp.tsx`.
- `search-autocomplete` Search autocomplete.
- `ask-ai-fullscreen` With `htpr-6936-ask-ai-fullscreen` on, Ask AI on `/search` opens the full-screen AI chat with that question in a new conversation. Exit full-screen AI chat returns to the search address, which still has the query. Off, Ask AI opens the existing chat panel.
- `search-server-start` With `htpr-7501-search-server-start` on, a full page load of `/search` with a query starts that search on the server. Results, tabs and order are that same search. A missing or mismatched server result falls back to the page searching itself.
- `search-once` With `htpr-7502-search-once` on, that full page load does not send the search a second time when the server already started the same query. Off, the page sends the search again.
- `index-drift-cron` `GET /api/cron/search-index-drift` (`src/app/api/cron/search-index-drift/route.ts`) compares every indexed comment copy with its ticket on each pass, repairs drifted rows, and posts the daily drift count once on ticket HTPR-9016. This is permanent: `htpr-9016-comment-copy-labels` is retired. Proof: `node --test tests/htpr-9016-index-sync.test.cjs`.
- `search-lookups` With `htpr-9015-search-lookups` on, AI search remembers one team route for a minute, reuses the Task Writer ticket search, and skips the memory list when board memory is off. The tickets returned stay the same. Off repeats those lookups.
- `phone-search-stable` With `htpr-9829-board-mobile-layout-stability` on, phone `/search` (`src/app/search/SearchChipsInput.tsx`) reserves a 44px chip row, and suggestions stay invisible and out of the page flow until their fixed position is measured. Off keeps the 40px row and shows suggestions in place first.
- `phone-search-dock` Phone `/search` at 390x844 (`src/styles/globals.scss` rule `.mobile-tab-bar-content .search-autocomplete`) ends at the top of the bottom navigation bar and scrolls on its own; the last Recent search, Tip or result row sits fully above the bar and a scroll at the end does not move the page behind. The focused suggestion overlay (`mobileSearchPickerStyle`, `watchMobileDockHeight` in `src/lib/search/mobile.ts`) contains overscroll and re-measures when the bar mounts or changes height, so it never paints over the bar icons. Desktop is unchanged. Proof: `node --test tests/htpr-9882-mobile-search-dock.test.cjs`.

## How to get to it (user POV)

Open `https://app.hypertask.ai/search` (or use the existing `/` search shortcut). A shared query uses **searchTerm**, e.g. `https://app.hypertask.ai/search?searchTerm=login%20is%3Aopen`. Sign in as Owner or QA; do not change the remaining flags. Use existing tasks only, without creating or modifying data.

## Driving it with agent-browser

Search layout is on for everyone, with no layout flag: suggestions are one in-flow list aligned with the input instead of the floating 18rem box. Empty bar shows Recent searches once, then Tips below them. Typing shows Ask AI, matching operators, then people (name plus email), labels or boards with matched letters bold. Entity values get grey inline completion (`from:Val` shows `entin Yeo`); Tab accepts into a chip. No live results while typing: results load only after accepting a suggestion or recent, pressing Enter, or loading a `searchTerm` URL. The old floating box has no live switch left: `SearchComp.tsx` hardcodes `layoutEnabled` true, so the off path is the committed tests, not a user 2343 run.

Live drive on production, 2026-11-20, QA 985:

```bash
ht-verify open /search --wait "#search-input"
ht-verify probe body --text        # Recent searches, then Tips (from:, commenter:, assignee:, in:, board:, label:, is:, before:, after:, on:, has:, type:, priority:)
ht-verify fill "#search-input" fr  # Ask AI, from:, then boards with counts; no result rows yet
ht-verify press Tab --wait 600     # from: accepted, people replies follow (Valentin Yeo, valentin.yeo@gmail.com, ...)
ht-verify open "/search?searchTerm=login%20is%3Aopen" --wait "#tasks-list"   # full page load: results, board tabs and counts from the server
ht-verify probe mark --count       # 68 on this query: matching title/snippet words are marked
ht-verify shot --session --out search.png
```

Every flag named below reads EVERYONE live (`ht-verify flags show <key>`), so an off
state is a committed-test proof, not a live one.

Label scope is permanent for everyone: positive board chips scope labels, muted ticket counts put unused labels last, unscoped same-name labels combine and filter by name, and Ask AI shows readable chip names.
Match highlights apply for everyone: verify from/assignee amber inbox name pills, matching label/board pills, safely marked title/snippet words and comment author before the snippet; desktop stays one truncated line, phone stacks, light/dark inherit inbox colours.

With search layout on for everyone and `htpr-6994-search-esc-leaves` off: Esc with suggestions closed restores the previous search in this tab, or empty recents + tips; empty searches always show that list, and board chips omit the extra text `#` while the icon and typed `#` picker remain.

1. Focus an empty bar: Search tips lists the operators (`from`, `commenter`, `assignee`, `in`, `board`, `label`, `is`, `before`, `after`, `on`, `has`, plus `type`, `priority` and, per the parser, `phrase` and `exclude`), each with an example and meaning. Click a tip, or use arrows then Tab/Enter: only its operator is inserted, ready for a value.
2. Type `fr`, `la`, `is`, `as`, `in`, `ha`, `af`, `be`, `bo`, `on`. Matching operators appear with grey inline completion. Refocusing an unfinished status, `has:` or date filter reopens its values; accepting a value keeps writing focus even after results return. Keyboard selection scrolls hidden tips into view. For `a`, arrows switch between `assignee:` and `after:` and update the ghost; Tab or Enter accepts. With `htpr-6994-search-esc-leaves` on, Escape returns to the page search was opened from, even with suggestions or tips open; with `htpr-7563-search-esc-footer` also on, the footer says "Esc to go back". With either flag off, the footer keeps "Esc to close". Only with `htpr-6994-search-esc-leaves` off does Escape dismiss the list without clearing text or leaving search; a second Escape follows the existing navigation behavior, including search-history restoration when search layout is enabled.
3. Accept `from:`/`assignee:`/`in:`/`board:`/`label:` and choose an existing, accessible value. These retain the existing permission-scoped people/board/label lookup and `@`/`#` shortcuts. Selecting a row uses its ID, not its display name, and preserves any free text and `-` exclusion.
4. `is:` offers only `open`, `done`, `archived`. `has:` offers `attachment`, `comment`, `due`, `due-date` (the last two mean the same thing). Every operator works with arrows and Tab/Enter, without a mouse.
5. `after:`/`before:`/`on:` offer Today, Yesterday, Last 7 days, This week and a valid typed `YYYY-MM-DD`. Shortcuts insert real ISO dates, not unsupported words. Dates are UTC; This week is Monday. `after:` excludes the chosen day and `before:` excludes it too: the shortcut selects a boundary, not an implicit range. `on:` matches that day. `2024-02-29` is accepted; `2026-02-30` is not suggested. Advanced typed `created:YYYY-MM-DD` and `updated:YYYY-MM-DD` remain supported.
6. While entering an operator value (including a fully typed value before acceptance), a coloured border frames just that filter, not the free text before it. Accepted chips use six distinct palettes: violet people, blue boards, rose labels, emerald status, amber dates, cyan `has`. Verify Porcelain and Graphite/AMOLED: chip text remains primary theme text; colours never replace readable labels.
7. Search for an existing text term such as `login is:open`: literal, case-insensitive matches in result titles are marked. Filter values are not highlighted as text. Title text is rendered by React, not injected as HTML.
8. Full page load: open a search address with a query in a new tab, not by moving inside the app. With `htpr-7501-search-server-start` and `htpr-7502-search-once` on, the results come from that one search. Ask AI on a non-empty query, with `htpr-6936-ask-ai-fullscreen` on, opens the full-screen chat; Exit full-screen AI chat returns to the same query. With `htpr-9015-search-lookups` on, an AI search still returns the same tickets.

## Gotchas

- Keyboard acceptance loses focus, Escape returns to the wrong page, or suggestions stop following the selected operator.
- Entity suggestions lose their access scope, date shortcuts use invalid boundaries, or result highlighting marks filter values.
- Ask AI from search opening the docked panel while `htpr-6936-ask-ai-fullscreen` is on, or Exit full-screen AI chat dropping the query.
- A full page load of a search sending a second search while `htpr-7502-search-once` and `htpr-7501-search-server-start` are on.
- `htpr-9015-search-lookups` changing which tickets an AI search returns.

### What proof to collect

`node --test tests/search-autocomplete*.test.cjs` exercises the real search input and reused `MentionListRows`, including keyboard acceptance, Escape propagation, typed dates, exclusions and entity lookup scope. Unit tests check parser-aligned operators and values, UTC dates, six colour mappings, full tips coverage and safe literal title highlighting. `npm test` also covers existing chip/parser/API regressions. For the search
load flags, record one full page load of a search query with
`htpr-7501-search-server-start` and `htpr-7502-search-once` on, Ask AI leaving
for the full-screen chat and returning with the query while
`htpr-6936-ask-ai-fullscreen` is on, and the same AI search tickets with
`htpr-9015-search-lookups` on and off.

### Cleanup

None. Use existing tasks only, without creating or modifying data.
