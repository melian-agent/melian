# Issue #626: a provisional check's trimmed copy is noted

The first own-build round on [pull request #677](https://github.com/melian-agent/melian/pull/677) found that the adjudication commit noted a trimmed shared copy only on a check that ran. A provisional mutation check whose shared copy was trimmed carried no note, so neither `melian review` nor `melian findings` said its shared copy differed from the local findings.

The fix notes a provisional check too. The renderers already print a provisional check's reason under "Provisional". A new test in `packages/pipeline/test/export-budget-attack.test.ts` failed on 935dd71b1 for the missing note and passes with the fix. Four hand mutants of the changed condition each failed a named test: the provisional comparison forced false, forced true, `||` turned to `&&`, and the status string emptied.

The same round found `docs/guidelines/core.md` still saying the terminal renderer omits every `ran` record's reason by default. The guideline now says the trimmed-copy note is printed whether or not `notes` is set.

The Actions round on 935dd71b1 also found no test of an oversized check reviewed without a record store. `packages/pipeline/test/guardrails-record-limit.test.ts` now reviews the 2,200-manifest guardrails check with no store: the verdict reads findings and blocks, no `records` check is added, no check carries the trimmed-copy note, and every local finding stays.
