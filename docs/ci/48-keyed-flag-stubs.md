## Keyed feature-flag test stubs (HTPR-10106)

The `flag-stubs` lane in `ci-checks` runs
`node scripts/check-flag-stubs.mjs "$BASE_SHA" "$HEAD_SHA"` against the merge base.
It rejects new literal unkeyed async `isFeatureEnabled` stubs in tests and names
`stubFlags({<key>: ...})` as the fix. Existing unchanged stubs pass; no baseline
file is used. Renames and formatting alone do not create violations.

CommonJS tests import `stubFlags` from `tests/helpers/flags.cjs`. The helper reads
`src/lib/flags/definitions` through the same loader as the TypeScript helper,
rejects retired keys when the stub is created or called, and rejects lookups
missing from the supplied map. The TypeScript helper still supplies definition
lists; its existing API is unchanged.

`tests/htpr-10106-keyed-flag-stubs.test.cjs` covers the helper, diff behavior,
exact-head and merge-base CLI behavior, CI wiring, and historical broken tests
from commits `a28538edc9` and `9f6bb1dd20`.
