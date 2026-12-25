# The stricter rule's round

For [issue #908](https://github.com/melian-agent/melian/issues/908). A round on [pull request #910](https://github.com/melian-agent/melian/pull/910)'s second fixes, 7d43db0bb...d46044d3c, did not block. It left one finding to acknowledge and five advisories.

- 9854ba779, findings 685fe78c1704f962, 1bcb0ee514d40cd3 and 5ff761a30cff787b: an earlier build could have stored a check record named `verifier`, if a host had handed in its own check of that name. A pull request with such a record now reads as not reviewed. No `melian` command hands one in, so the decision names the exception, and the rule stands.
- 9854ba779, finding 4b10e27961d5ea8b: the export left out such a check, but the verdict and the account still counted it. `suppliedChecks` now leaves it out for all three. Its test failed first, with `verifier` in the account.
- 9854ba779, finding 203839b524d47aca: the refusal quoted the record's own name, which whoever wrote the record chose. It now says only that the record names a producer with a record of its own kind.
- 1f82b82944d41d46: the pass edited this pull request's own earlier entry to add a link to the issue. No other pull request holds that entry, so it stays.

[2026-12-25-issue-908-second-fix-round-mutants.json](2026-12-25-issue-908-second-fix-round-mutants.json) covers d46044d3c...9854ba779 with claims in `record-payloads.ts` and `review.ts`: 7 mutants, 6 killed, each run alone against its named test, and one equivalent.
