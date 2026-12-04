# Issue #688: the verifier states its choice of severity once

[Issue #688](https://github.com/melian-agent/melian/issues/688) lets the verifier state its choice of severity after a report that left it out. On two of ten holdout reviews, a verifier judged a P1 too high and left `lower` out of its report. Its second report, which carried the lowering, was refused, and the P1 blocked.

`report_verdict`'s `lower` now takes `{ severity, reason }` or `"none"`. A confirmed or plausible report with neither is recorded. The tool says no choice was stated and that one later report at that verdict may state it. Such a later report adds its choice, and with a lowering, the lowering and its evidence; the first report's reason and answers stand. Once a choice is stated, the first-report rule holds as before. [The decision](../decisions/2026-12-04-a-claims-choice-of-severity-is-stated-once.md) amends the first-report decision.

The stored verification records the choice as `choice`, so the findings document goes from version 12 to 13. A version 12 record reads unchanged and counts as stating none. `test/fixtures/findings-v12-previous/` holds a document that version 12's code wrote at `61848c503`, and its reopen test shows that a version 12 report never stands as the stored report of a claim verified at the new verifier version. The verifier's version hash moves, so stored rounds are verified once again.

The failing test came first. On `61848c503`, a confirmed report with no `lower` followed by one with a valid lowering ended at P1; after the change it ends at P2. Two verifier corpus goldens cover a choice after none, with its replay, and a lowering after `"none"`.

These files guard trust: `packages/core/src/verification.ts`, `packages/pipeline/src/lens-tools.ts` and `packages/pipeline/src/verification-instructions.ts`. `packages/pipeline/src/findings.ts` writes the stored shape, so it guards durability. Their mutants are proved by hand, as the pull request's report records.
