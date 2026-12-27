# Announcements admin API

## Sub-features

- `announcements-admin-api` Announcements admin API.
- `latest-updates-week` Latest Updates reaches back seven days, groups notes under day headings, and shows the last notes job run in the panel footer. It lives in `src/components/sidebars/Announcements/index.tsx`, `src/utils/controllers/users/getAnnouncements.ts`, `src/lib/rocketDigest/panel.ts` and `src/app/api/users/announcements/getLastDigestRun/route.ts`.
- `rocket-digest-features-only` Rocket digest v6 announces only end-user feature additions. A ticket needs a `FEATURE` label or `[FEATURE]` title, with no other type tag and no internal label or title (`isEndUserFeature` in `src/lib/rocketDigest/selection.ts`). Tickets in `No Flag` that came from a `Flag:` column or carry a non-release flag label count as retired flags and are skipped. `getUserAnnouncements` hides digest entries below `DIGEST_VERSION` at read time; the next run posts at most 10 catch-up entries, then deletes the older ones. Manual announcements stay.

## How to get to it (user POV)

The in-repo rocket-digest cron (`src/app/api/cron/rocket-digest/route.ts`, daily cron `23 7 * * *` in `vercel.json`) reads and posts the in-app announcements through three admin routes: `GET /api/admin/announcements/getAnnouncements`, `POST /api/admin/announcements/updateAnnouncement`, `DELETE /api/admin/announcements/updateAnnouncement?announcementId=<id>` and `POST /api/admin/postAnnouncement`. It authenticates with the owner announcements credential; admins in the app use a Firebase ID token with the `admin` claim. Users then see the announcements in the sidebar.

## Driving it with agent-browser

Without any login, probe all four method/route combinations against https://app.hypertask.ai. Each must answer JSON `{"error":"Unauthorized"}` with status 401, never Vercel's HTML 500 page (`x-matched-path: /500`). Two routes are App Router, `src/app/api/admin/announcements/getAnnouncements/route.ts:11-34` and `src/app/api/admin/postAnnouncement/route.ts:11-26`, and one is a Pages API file, `src/pages/api/admin/announcements/updateAnnouncement.ts:19-52`, with the owner secret checked before Firebase in `src/lib/admin/requireAnnouncementAdmin.ts:4-40`. Also send `Authorization: Bearer not-a-real-firebase-token` to `postAnnouncement`: 401 JSON proves a safe denial, not that Firebase Admin loaded: import or initialization failures also return 401. With an authorized admin QA account, a valid Firebase admin ID token must succeed on the read-only announcements GET to prove that auth path works; if unavailable, record that proof as unreachable. Never use the owner credential for writes from QA; the cron's next daily run (cron `23 7 * * *`) is the end-to-end proof.

Locally, `node --no-experimental-require-module -e "require('firebase-admin/auth')"` reproduces Vercel's module loading: it must not throw `ERR_REQUIRE_ESM`.

### Hands-free drive on production

```bash
node .claude/skills/verify-qa/scripts/feature-map-drive.mjs announcements-admin-api --dir /tmp/feature-map-drive
```

Prints `PASS` or `FAIL` per step, writes `result.json` and screenshots into `--dir`, and ends with
`announcements-admin-api ok`. It refuses any base except `https://app.hypertask.ai`, uses the `qa-login` identities,
creates only fixtures its own cleanup removes, and never prints a cookie, token or email address.

## Gotchas

- A dependency upgrade makes firebase-admin load an ESM-only package through `require()` (HTPR-7126: jwks-rsa 4 with jose 6). Vercel then crashes the function before the handler runs, so even requests without a login get the 500 page. Local Node hides it.
- Loading Firebase Admin at the top of the auth guard, so the owner credential path depends on it.
- Recipient fanout in `src/utils/controllers/announcements/createAnnouncement.ts` writes `UserAnnouncement` batches idempotently (`skipDuplicates` and deduplicated user ids); rocket-digest runs reuse this path on retries.

### What proof to collect

Checklist written before QA; the four no-login method/route responses with status and body (text plus a rendered screenshot); the bogus Firebase token response. Doctor: merge SHA production deployment success and /my-tasks signed in with a QA account. Record the account id, never credentials. Publish a self-contained HTML report on the ticket and attach proof and key screenshots.

### Cleanup

The unauthenticated denial probes stop before persistence and need no cleanup. The signed-in doctor can create missing announcement recipient rows for the QA account through app-shell bootstrap. Record this side effect and retain those normal account records; do not delete announcements or recipient rows as QA cleanup.
