# Issue 779: small fixes from the round on the root refusal

The [`melian round` workflow run 49483124270](https://github.com/melian-agent/melian/actions/runs/49483124270) on [pull request #802](https://github.com/melian-agent/melian/pull/802), at c8e914db0, raised findings on the Linux workspace for [issue #779](https://github.com/melian-agent/melian/issues/779). The coordinator chose which to fix in this pass: the plain defects with a fix of a few lines. Each fix started from a test that failed at the head before it.

- 0a3f01920 refuses a workspace when Melian's effective user ID is root, not only its real one (b1cfd089526b06b2). The test with a real ID of 1 and an effective ID of 0 failed first with `expected undefined to be 'Melian runs as root…'`.
- 788de3f7c denies the home directory the password database names, from `os.userInfo()`, wherever `$HOME` points (86b2b53a57bf3d98). Where the lookup fails, no workspace opens. Both new tests failed first: the read of `~/tools` was refused as missing, and the failed lookup opened the workspace.
- 0dd9153ba refuses a workspace that reads `/proc`, which `/proc/self` and `/dev/fd` resolve to (9134b5b1fe4d1036). The test failed first with `{ opened: ['/proc/14428'] }`.
- d0187ab96 matches npm's `npm_config_*` variables in any letter case, as npm's own loader does (2bcc24d55ebc36b8, abc2314d20b74587). The test failed first with no paths listed. Asking npm for the effective locations stays with [issue #822](https://github.com/melian-agent/melian/issues/822).
- d02e298e6 makes the real-sandbox `/proc` search prove it read something (24179106b30c7019): the same search must find the sandbox's own process. With the search made blind, the new check fails with `expected 'searched\n0\n'` and the old one passed.
- 85c4a9a5b denies writes to `/private/tmp/claude` wherever it exists (78647812c719e5ed). sandbox-runtime makes both spellings writable, and the adapter denied only `/tmp/claude`. The test failed first with `expected [ '/tmp/claude' ] to deeply equal [ Array(2) ]`. A missing path stays undenied, as the convenience paths do: sandbox-runtime binds no write path that does not exist, and a deny of a missing path makes a mount point on the host.

02d13a848067a465 did not reproduce. The read-entry pattern already refuses a path ending in a line break, because JavaScript's `$` without the `m` flag does not match before one. 368be4f40 pins it with the cases "a trailing newline" and "a trailing carriage return" in `packages/core/test/config.test.ts`. The existing case beside them accepts the same path without the break.

The other half of 78647812c719e5ed says `sandbox-workspace.ts` is missing from adjudication's module hashes. No producer's code reaches the file, adjudication's included, by `reachedModules` in `scripts/code-hashes.mjs`, and the gate's code-hashes test fails on any reachable module a producer's list lacks.

The container runs as root, so the real-sandbox suites skip there. They ran as an unprivileged user created for the purpose, with `MELIAN_PROBE_SANDBOX=1`: `sandbox-workspace-real.test.ts` and `linux-workspace-sandbox.test.ts` passed, 36 of 36.

`sandbox-workspace.ts` guards trust and sends signals, so `melian mutants list` sets it aside. [The inventory](2026-12-15-issue-779-review-fixes-mutants.json) lists all 101 mutants `scripts/instrument-mutants.mjs` gives on the lines this pass changed. 97 are killed and one needed a new test, acb6b523b. Each of those ran its one named test alone, which passed unmutated and failed mutated. Three are equivalent. None touches a kill call.
