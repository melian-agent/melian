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
