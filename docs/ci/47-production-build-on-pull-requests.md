## The production build runs on every app pull request (HTPR-9845)

Before this check, no pull request built what production ships. HTPR-9450 moved
`browser-build` and the four page shards off the pull request; the smoke build
then ran only on a production push and nightly, and it ran `npx next build` with
no heap cap. The only build with the production command was Vercel's, after merge.
Every release that outgrew the build machine was therefore first seen on
`production`: HYCI-230, HYCI-244, HYCI-252 and HTPR-8459 each arrived as a red
deployment after the merge, not a red check before it.

`production-build` in `.github/workflows/ci-tests.yml` closes that hole. On a
non-draft pull request whose diff touches app code it runs the exact production
command, `npm run build`, which carries `NODE_OPTIONS=--max-old-space-size=3840`,
`NEXT_WEBPACK_PARALLELISM=1` and `next build --webpack` from `package.json`. The
command is the same one a developer runs locally, so a failing check is
reproducible on a laptop with `npm run build`.

The V8 cap alone does not describe the production failure: the HYCI-230,
HYCI-244, HYCI-252 and HTPR-8459 builds were OOM-killed by the 8 GB container
while V8 stayed inside its cap. The job therefore runs the command in a container
bounded like the build machine, `--memory 8g --memory-swap 8g --cpus 4`, so the
process tree meets the same ceiling Vercel applies. A container kill and a V8
`Reached heap limit` both fail the job, which is what production saw.

The job is path-filtered by the existing `.github/scripts/ci-change-scope.cjs`
answer: a docs-only, skill-only or test-only PR runs the job's scope step and
skips the build, like `browser-build` does. `ci-tests` needs it, so a red or
missing build on a pull request is a red required check. On a production push the
job is skipped, because Vercel builds that commit itself.

The cost is one job on an app-code PR and up to forty minutes of its wall clock,
the production build timeout Vercel enforces. It does not run beside another app
compile on the pull request lane: `browser-build` no longer runs there.

The check catches each past production-only build failure by construction,
because it builds the same tree with the same command under the same limits:

- HYCI-230 (`bbfd33eeea`, HTPR-7788 plus the 3584 MB cap)
- HYCI-244 (`32e64396f1`, the New Task Auto picker)
- HYCI-252 (`385a43bd02`, the section-columns work)
- HTPR-8459 (`e5265efa65`, the webpack cache flush that peaked at 7 GB)

`tests/build-memory-config.test.cjs` fails if the job stops running on pull
requests, stops using `npm run build`, raises the heap cap, loses the 8 GB
container bound, or leaves `ci-tests` without it.
