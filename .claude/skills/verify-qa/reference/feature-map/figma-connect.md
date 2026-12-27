# Figma connect

## Sub-features

- `figma-connect` Figma connect.
- `figma-cards-open` Figma card headers, titles, preview images and **Open in Figma** links open the Figma file in a new tab, and read-only ticket descriptions, comments and standalone Figma file links hydrate as clickable cards.

## How to get to it (user POV)

Settings > Accounts (`/settings/accounts`, `src/components/Modals/Settings/AccountsSection.tsx`) shows a **Connected apps** card with a **Figma account** row. The row's button reads **Connect Figma** until the user links an account, then shows the Figma name with **Disconnect**. The button starts OAuth at `/api/figma/oauth/start`; Figma returns to `/api/figma/oauth/callback`, which saves the user's Figma link and bounces back to Settings > Accounts. Linked Figma frames in tickets render as a compact attachment card through `src/app/api/figma/oembed/route.ts`, using the user's link when connected. The card itself is `src/components/RTE/Extensions/FigmaTiptap/figmaCardElement.ts`, mounted by the editor node view in `src/components/RTE/Extensions/FigmaTiptap/index.ts`, and read-only comments hydrate it from `src/components/PageComponents/TaskDetail/CommentAndDescription/CommentContainer/InnerHTMLComment.tsx` (mounted by `src/components/PageComponents/TaskDetail/CommentAndDescription/CommentContainer/CommentText.tsx`) without booting a full editor. The card paints its header immediately from the URL slug (Figma mark, file title, **Figma** tag, **Open in Figma**, **Live preview**), and only downloads a preview image when the card scrolls near the viewport. Clicking a preview image opens `src/components/RTE/Extensions/FigmaTiptap/figmaFullscreenOverlay.ts`, a full width and height static preview of that frame on a `z-popup` dialog over the page; it never loads an iframe. Nothing boots Figma's live iframe until someone presses **Live preview**: the inline button swaps the card gallery for the interactive iframe, and the fullscreen header carries its own **Live preview** toggle that swaps the fullscreen image for the same iframe and back. Pressing **Hide preview** inline returns to the static gallery when frames exist. A disconnected user sees the same header plus a **Connect Figma** link, and the card stays one row when no preview is available. Always on since HTPR-6136; flag removed in HTPR-7402. Card and caching behaviour added in HTPR-10135.

## Driving it with agent-browser

1. Sign in with the QA state, open `https://app.hypertask.ai/settings/accounts` at 1440x900. The **Connected apps** card is fetched after load: wait for the text `Connect Figma` (about 4s here), not just for the page. Expect the heading above **Passkeys**, the **Figma account** row, and one **Connect Figma** link whose `href` is `/api/figma/oauth/start?returnTo=%2Fsettings%2Faccounts`.
2. In the page, `fetch("/api/figma/connection")`. Expect 200 with `configured: true` and `connection: null` for an unlinked user; signed out it is 401.
3. Click **Connect Figma** and stop. The browser leaves for `www.figma.com`; when it has no Figma session it lands on `https://www.figma.com/login`, not `/oauth`, and no `client_id` is visible in the address. Do not authorize a real Figma account.
4. Repeat step 1 with the browser context created at 390x844 and an iPhone user agent. The same row and link render; give it the same ~4s.

With the CLI: `ht-verify api GET /api/figma/connection --state ~/.config/hypertask-videos/storageState-qa.json`
returns `{"configured":true,"connection":null}` for user 985.

### Hands-free drive on production

```bash
node .claude/skills/verify-qa/scripts/feature-map-drive.mjs figma-connect --dir /tmp/feature-map-drive
```

Prints `PASS` or `FAIL` per step, writes `result.json` and screenshots into `--dir`, and ends with
`figma-connect ok`. It refuses any base except `https://app.hypertask.ai`, uses the `qa-login` identities,
creates only fixtures its own cleanup removes, and never prints a cookie, token or email address.

## Gotchas

- When a Figma connection reply is not JSON, the console shows `[AccountsSection] Could not parse the Figma connection response`, or `[AccountsSection] Could not parse the Figma disconnect response` after Disconnect. The card still shows its normal error.
- The **Connected apps** card disappears, or the Figma routes answer 404 for a signed-in user.
- **Connect Figma** bounces straight back with `figma_error=not_configured` (the server lost its Figma keys).
- Read the card only after the connection fetch returns; while it is in flight the action reads **Loading**, not **Connect Figma**.
- An unconfigured server renders a disabled `<button>`, not a link, so an `<a href>` selector finds nothing.
- `/api/figma/oembed` answers 200 `{title, canConnectFigma:true, previewUnavailable:true}` for a user with no Figma link, or a public cover thumbnail when Figma's oEmbed endpoint has one. It never returns `liveEmbed`, so a 200 there says nothing about the connection.
- A Figma card shows no preview image while the file is private, the user is disconnected, or Figma times out. The card then stays a single header row on purpose.
- Repeat views make no network call. Previews are cached in browser memory for 10 minutes, in the browser HTTP cache for `max-age=900`, and in Redis for 15 minutes under `figma:preview:v1:<sha256>`, keyed per user, per connected Figma account and per normalised URL, and only after the stored Figma token resolves: a disconnected or reconnected account never reads another account's cached preview.
- File links read `GET /v1/files/:key?depth=1` for the title and thumbnail, the same `file_content:read` scope the token already has; no `file_metadata:read` call is made.
- No seeded preview route (neither `/detail/project-{id}/1` nor `/snippets`) carries a pre-existing Figma card, so a preview run must NOT click **Live preview** on `/snippets` or `/detail/project-{id}/1`; there is no card to click it on. Prove the feature on preview with these three reachable checks instead:
  - `GET /api/figma/oembed?url=https%3A%2F%2Fwww.figma.com%2Fdesign%2Fabc123456789012345678901%2FPricing-Test` returns HTTP 200 with `"Pricing Test"` and `"previewUnavailable":true` in the body and no `liveEmbed`. Do not require `"canConnectFigma":true` on preview: preview has no Figma OAuth keys, so the card never offers **Connect Figma** there.
  - `/settings/accounts` shows `"Figma account"` on desktop and on phone.
  - `/detail/project-{id}/1` loads cleanly on desktop and on phone; do not assert `"Figma"` text on that un-seeded ticket.

### What proof to collect

Checklist written before QA; screenshots of Settings > Accounts on desktop and phone; the `/api/figma/connection` status; the OAuth redirect host. Record account ids only.

### Automated evidence

`node --test tests/figma-accounts-settings.test.cjs` renders Accounts with mocked connection responses and checks configured OAuth links, the disabled unconfigured button, and the connected name with Disconnect.

`node --test tests/figma-card.test.cjs` covers the ticket card: title from the URL slug, viewport-gated fetch with a 200px root margin, zero iframes until **Live preview**, the compact header-only fallback, two low-priority lazy images, the resolved client cache, and the node view. `node --test tests/htpr-10184-figma-fullscreen-preview.test.cjs` covers the fullscreen preview: a preview image opens `[data-figma-fullscreen]` with a full-viewport image and zero iframes, the fullscreen **Live preview** toggle mounts and removes the Figma iframe, the inline **Live preview** toggle returns to the gallery, Escape, backdrop, the Close button and `card.destroy()` all dismiss it without leaking the key press, and Prev/Next plus the arrow keys page through frames. `node --test tests/figma-oembed-route.test.cjs` covers the route: no `liveEmbed`, 900s cache headers, Redis hits, jpg frames at scale 0.5, node and file lookups, and the disconnected card.

### Cleanup

None: the run never links a Figma account.
