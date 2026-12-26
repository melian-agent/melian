# FINDING-17. `TierAccount` alone decides which skips let a review pass

The checks a tier names are the review's manifest. A check in it with no record is recorded as skipped (`Manifest` in `packages/core/src/adjudication.ts`).

A skipped check normally leaves a review not reviewed. An allowed skip does not. `TierAccount` works out which skips are allowed, and readers of a round check that list again with `refusal`. It gives leave for six reasons only:

1. `checks.allowSkip` names the check.
2. It is a lens of the tier, loaded and enabled, and the lenses selected for this change cover no file with it ([LENS-7](2026-12-26-a-lens-whose-paths-match-nothing-is-an-allowed-skip.md)).
3. It is a `decisions.*` question with no provider.
4. It is `static.mutation`, and the change has no production lines.
5. It is a lens whose policy floor is `skip`, which triage chose to skip after seeing the whole change.
6. It is a lens name with no owed file, in an answer the reader itself computed (`covered`, [STORAGE-32](2026-12-26-an-owed-only-round-acts-on-the-answer-it-rebuilt.md)).

A lens switched off with `enabled: false` gets no leave of its own. Only `checks.allowSkip` can let its skip pass. A missing fact allows none.

Why: A verdict must never read passed because something was not counted. A forged account that allowed every skip would pass elsewhere.

Decided: coordinator 2026-11-17, [issue #547](https://github.com/melian-agent/melian/issues/547) (ratified); `covered` builder; the manifest not recorded

Serves: [promise 13](../promises.md).
