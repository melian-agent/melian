# Remove `Manifest.allowSkip`, which nothing called

[Issue #824](https://github.com/melian-agent/melian/issues/824).

`Manifest.allowSkip(name)` let a caller add a skip that the review may pass with, outside `TierAccount`, where those skips are derived. Nothing called it, in source or in tests. The design review for [issue #810](https://github.com/melian-agent/melian/issues/810#issuecomment-7722838071) found it, and the maintainer ruled on 2026-12-15, in the coordinator's session, to remove it in a pull request of its own.

The method is gone, and the manifest's list of allowed skips is now read-only: the constructor sets it and nothing changes it. [The core guideline](../guidelines/core.md)'s `Manifest` row no longer lists it; Codex's adversarial review found that row, which the first commit missed. A historical line in `docs/spikes/enola-coverage.md` still names the method; it records what a past measurement saw and stays as written.

No mutant to prove: removing a method no one calls leaves no line for a mutant to change.

Melian's own-build round on 23edf6df0 raised, at acknowledge, that no test pinned the removal (finding 9110c4860150f490). `packages/core/test/manifest.test.ts` now does, with a positive control. Each change it guards was run by hand against the one test, which passed unmutated first:

| Change | Result |
|---|---|
| The method restored | Type checking fails on the test's `@ts-expect-error`, and the test fails |
| The constructor keeps the caller's array, not a copy | The test fails |

Codex's second review found that `skippable()` handed out the internal list, so a cast and a `push` could still widen the skips at run time. The constructor now freezes its copy. The new test, "hands out its skips read-only", failed on b5fb3ad91 because the push went through, and passes with the fix. Both mutants were run by hand against their one test:

| Change | Result |
|---|---|
| The freeze removed | "hands out its skips read-only" fails |
| The caller's array frozen, not a copy | "takes its skips from its constructor alone" fails with a `TypeError` |

Codex's third review asked for the enumerated inventory. `melian mutants list origin/main...HEAD --claims-in packages/core/src/adjudication.ts --json --all` gives one generated mutant, the copy `[...allowSkip]` replaced by `[]` at `adjudication.ts:386`, saved with its claim in [2026-12-16-issue-824-mutants.json](2026-12-16-issue-824-mutants.json). At b33c0f77b, "Manifest > passes a skip its constructor allowed" passed unmutated and failed mutated, `expected false to be true`. The other row, a string in `code-hashes.ts`, is ignored by configuration.

The Actions round on 21660245d raised finding 6251374101bb2af3, P2 acknowledge: with `Object.seal` in place of `Object.freeze` at `adjudication.ts:386`, every test still passed, because no test replaced an existing entry of `skippable()`. A sealed list lets a caller swap an allowed skip for one the constructor never allowed. The new test, "hands out its skips read-only, so no caller swaps one for a skip it never allowed", builds a manifest of `static.tsc` whose only allowed skip is `static.biome`. It assigns `static.tsc` to `skippable()[0]` and expects a `TypeError`, the list unchanged and the manifest incomplete. The enumerator does not generate this swap, so it has no row in the inventory. It was run by hand at 3f4d6cd17, against the one test, with one test collected:

| Change | Result |
|---|---|
| None | The test passes |
| `Object.freeze` replaced by `Object.seal` | The test fails at the assignment: `expected function to throw an error, but it didn't` |

The three earlier `Manifest` tests each still pass under the seal swap, as the finding said.

The three reviews did not all run on one head, as the one-head rule asks. The review of record and the own-build round ran at 23edf6df0. The first Actions round started on 23edf6df0, but the pull request moved during it, so it posted no findings. Codex's reviews ran at later heads, the last at b33c0f77b, after fixes had been pushed. The coordinator chose, on 2026-12-19, not to run Codex or the review of record again: under the maintainer's ruling of 2026-11-28 they run once, and a fix pass gets a Melian round alone.
