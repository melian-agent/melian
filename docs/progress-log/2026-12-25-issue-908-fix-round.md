# The first fixes' round, and a stricter rule

For [issue #908](https://github.com/melian-agent/melian/issues/908). A round on [pull request #910](https://github.com/melian-agent/melian/pull/910)'s first fixes, b55a60825...7d43db0bb, did not block. It left four findings to acknowledge.

- 5110003ac, findings ba0b561286b5dd44, 3091a3813113f427 and 30b65893e814da9b: the first fix refused a lens's finding only in a check record that said it was skipped. One that said it ran still passed, as it did before this pull request. A check record named for a lens, a decision question or the verifier is now refused whatever its status, which replaces the earlier guard. The three names share one test in core, `hasOwnRecord`, which the export and the account's check use too.
- 5110003ac, finding 38058900518570b5: no test showed that a check no proof covers still shares its finding when it ran. Two cases now do, and both fail with `!counted` removed from the export's guard, a mutant Stryker does not generate.

The tests of the refused names failed without the fix: the payload check accepted each. The export wrote a check record a host had handed in under the verifier's name, and its test failed for that.

[2026-12-25-issue-908-fix-round-mutants.json](2026-12-25-issue-908-fix-round-mutants.json) covers 7d43db0bb...5110003ac with claims in `record-payloads.ts` and `review.ts`: 17 mutants, all killed, each run alone against its named test.
