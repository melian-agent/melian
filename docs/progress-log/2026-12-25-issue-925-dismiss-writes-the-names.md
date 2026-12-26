`melian dismiss --records` now writes a dismissal that names the reports it answers, for [issue #925](https://github.com/melian-agent/melian/issues/925), stacked on the reader in [pull request #929](https://github.com/melian-agent/melian/pull/929). [The decision](../decisions/2026-12-25-a-dismissal-names-the-reports-it-answers.md#melian-dismiss) holds the rule.

- The command reads the finding from the store, `dir:` or a pull request's own `melian/state`, so a machine that never reviewed the change can answer what a GitHub Actions round found. A machine that did review it decides its own verdict again from the same answer.
- `StoreFindings` gathers every report a person can still answer and writes one record for each finding dismissed. Planted text is dismissed by its own ID alone. A false alarm takes back a dismissal of another kind made before a push.
- `decideRecords` decides every round of the revision from the store alone, with no review on the machine and no model. [Issue #806](https://github.com/melian-agent/melian/issues/806) can call it when a dismissal lands. `packages/cli/test/dismiss-shared.test.ts` shows it go from failure to success.
- The writer of version 2 records is gone, and a review exports no dismissal. A review still warns of each one made with no store.
- A review made with `--owed-from` takes its verdict from the shared records, so a dismissal never decides it again. The command names the review to run, and `melian publish` refuses the verdict until then.

The first reviews of [pull request #935](https://github.com/melian-agent/melian/pull/935#issuecomment-8089423166) changed these, by [a decision of its own](../decisions/2026-12-26-melian-dismiss-answers-from-the-shared-records.md). Each has a test that failed first:

- the command says whose dismissal it replaces, and names every finding the store's merge dismisses;
- it refuses a refuted finding with no store too, and answers from the store at a head this machine has since reviewed past;
- a dismissal is warned of as unshared even when an older record says the same;
- the agent skills ask the user before they share a dismissal on GitHub.

The reviews' one blocking finding, a false alarm that could never answer a run's early copy, is fixed in [pull request #929](https://github.com/melian-agent/melian/pull/929). A whole-review test in `packages/cli/test/basis-round.test.ts` holds it.

[The `melian round` on `main`](https://github.com/melian-agent/melian/pull/935#issuecomment-8099512452) left 13 to acknowledge. Twelve were fixed, and the maintainer dismissed the other. Five of them, and one of the first reviews', broke one feature: the verdict of a review made with `--owed-from`, rebuilt on this machine from the store's answer. It was taken out rather than patched again. The rounds over those fixes found three more, each about when `melian publish` must refuse an old verdict or when a dismissal counts as done, and each fixed with a test that failed first.

[2026-12-26-issue-925-dismiss-writes-mutants.json](2026-12-26-issue-925-dismiss-writes-mutants.json) holds the 524 mutants of the ten files that guard trust or durability, listed over f3116a51c...98bdb1401. Each was run by hand against one named test alone, which passes unmutated: 515 fail their test, and nine are equivalent, each with its reason. All ran on 26 December 2026, at ffadfc1d0 or, where a later fix changed the line, at the head after it.
