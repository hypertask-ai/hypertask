# Pricing and trial

## Sub-features

- `pricing-redirect` Pricing and trial surface.
- `trial-paywall` Pricing and trial surface. An alternate trial modal, `src/components/Modals/TrialPlan/TrialModalV2.tsx`, loads the signed-in user's team for its start-plan button; no screen mounts it today.
- `checkout-returns` Pricing and trial surface.

## How to get to it (user POV)

`/pricing` legacy entry routes into Plans (`src/app/pricing/page.tsx`, `billing-and-plans.md`). `/trial` is the paywall; `/trial-plan-confirmation` and `/full-plan-confirmation` are checkout returns.

## Driving it with agent-browser

`agent-browser` or `ht-verify`, headless, `https://app.hypertask.ai/...?realtime=on`, QA state `~/.config/hypertask-videos/storageState-qa.json`.

Signed in as QA 985, open `/pricing` and confirm redirect into `/settings/plans`. Open `/trial` and record **Choose Your Plan** or redirect home when trial is used. Do not choose a plan or enter payment. Record checkout return URLs as UNREACHABLE without an in-flight session.

### Hands-free drive on production

```bash
node .claude/skills/verify-qa/scripts/feature-map-drive.mjs pricing-and-trial --dir /tmp/feature-map-drive
```

Prints `PASS` or `FAIL` per step, writes `result.json` and screenshots into `--dir`, and ends with
`pricing-and-trial ok`. It refuses any base except `https://app.hypertask.ai`, uses the `qa-login` identities,
creates only fixtures its own cleanup removes, and never prints a cookie, token or email address.

## Gotchas

Trial choice can create Stripe customers. Reset and comp tools are on `admin-and-owner-tools.md`.

### What proof to collect

Screenshot the primary heading and one representative control at 1440x900 and 390x844 when the layout differs. Save the URL, account, and flag mode when a flag gates the control.

### Cleanup

Archive or delete only fixtures this check created. Leave production boards unchanged on read-only passes.
