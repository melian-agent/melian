The record format of the first fix-check design is gone, for [issue #961](https://github.com/melian-agent/melian/issues/961), by [the decision](../decisions/2026-12-28-the-first-fix-check-designs-record-format-goes.md).

- Core: `lensPayloadV5Schema`, `LensPayloadV4`, `LensPayloadV5`, the checks on a version 5 payload, and a claim's `checks` with its rules. `LensPayload` is now version 4 alone.
- The coverage reader: the injection attempts a "fixed" answer flagged, a finding a run restated, and each test of a claim's `checks`.
- The tests that held only those rules. The ones that used version 5 as a convenient record use version 4, with the same outcome.

`packages/core/test/lens-payload-versions.test.ts` holds that versions 1 to 4 read as before, and that version 5 and each of its fields are refused. `review-payloads.test.ts` holds that a claim with `checks` is refused.

One test changed what it says. A quick report whose file left its lens's reach waits for a person once a verifier judged it, whatever the verifier said. The old test asked that of claims on a lens's fix check, where "refuted" meant only that the report was fixed, and left nothing open. No such claim can exist now.

## The mutation proof

[The inventory](2026-12-28-issue-961-unused-fix-format-mutants.json) covers `record-payloads.ts`, `answered-reports.ts` and `coverage-reader.ts` over `6edf4c374...3037b3c75`: 36 mutants. 35 are each killed by one named test, run alone at `3037b3c75`, where it passed without the mutant and failed with it. One cannot matter, and says why.
