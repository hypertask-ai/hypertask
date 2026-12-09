# HTPR-10106 historical unkeyed flag stubs

These are unchanged test files from broken retirement states, saved without `.test` and with a `.txt`
suffix so test discovery cannot run them. The regression test passes their contents
through the new-stub check as additions and asserts the exact offending lines.

- `a28538edc9:tests/htpr-8099-smart-label-refusal.test.cjs` retains the keyless error/boolean stub and obsolete refusal cases.
- `a28538edc9:tests/htpr-7061-remind-without-inbox.test.cjs` retains the keyless boolean stub and on/off loop.
- `9f6bb1dd20:tests/htpr-8200-blocker-list.test.cjs` retains two keyless stubs and the obsolete disabled response case.

The check compares each change with its merge base. These fixtures are proof inputs,
not a baseline or a skip list.
