`melian dismiss --records` now writes a dismissal that names the reports it answers, for [issue #925](https://github.com/melian-agent/melian/issues/925), stacked on the reader in [pull request #929](https://github.com/melian-agent/melian/pull/929). [The decision](../decisions/2026-12-25-a-dismissal-names-the-reports-it-answers.md#melian-dismiss) holds the rule.

- The command reads the finding from the store, `dir:` or a pull request's own `melian/state`, so a machine that never reviewed the change can answer what a GitHub Actions round found. A machine that did review it decides its own verdict again from the same answer.
- `StoreFindings` gathers every report a person can still answer and writes one record for each finding dismissed. Planted text is dismissed by its own ID alone. A false alarm takes back a dismissal of another kind made before a push.
- `decideRecords` decides every round of the revision from the store alone, with no review on the machine and no model. [Issue #806](https://github.com/melian-agent/melian/issues/806) can call it when a dismissal lands. `packages/cli/test/dismiss-shared.test.ts` shows it go from failure to success.
- The writer of version 2 records is gone, and a review exports no dismissal. A review still warns of each one made with no store.
- A review made with `--owed-from` takes its verdict from the shared records, so a dismissal decides it again only by the store's own answer, and only when the store holds every record the review counted. Otherwise the command records the dismissal, says what to run, and `melian publish` refuses the verdict until then.

The first reviews of [pull request #935](https://github.com/melian-agent/melian/pull/935#issuecomment-8089423166) changed these, by [a decision of its own](../decisions/2026-12-26-melian-dismiss-answers-from-the-shared-records.md). Each has a test that failed first:

- the store must hold every record the review counted, which the review's stored input now lists, before a dismissal decides that review again;
- the command says whose dismissal it replaces, and names every finding the store's merge dismisses;
- it refuses a refuted finding with no store too, and answers from the store at a head this machine has since reviewed past;
- a dismissal is warned of as unshared even when an older record says the same;
- the agent skills ask the user before they share a dismissal on GitHub.

The reviews' one blocking finding, a false alarm that could never answer a run's early copy, is fixed in [pull request #929](https://github.com/melian-agent/melian/pull/929). A whole-review test in `packages/cli/test/basis-round.test.ts` holds it.

[2026-12-26-issue-925-dismiss-writes-mutants.json](2026-12-26-issue-925-dismiss-writes-mutants.json) holds the 569 mutants of the eleven files that guard trust or durability, listed over 2eb620b61...1a0d1ffb3. Each was run by hand against one named test alone, which passes unmutated: 560 fail their test, and nine are equivalent, each with its reason. Those a later commit left alone ran at the head that wrote them. `adjudication.ts` changed a stored type alone, which has no mutant.
