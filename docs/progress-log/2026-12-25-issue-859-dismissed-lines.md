# The coverage reader ends a dismissal by the lines it cites

[Issue #859](https://github.com/melian-agent/melian/issues/859), with [issue #794](https://github.com/melian-agent/melian/issues/794). [The decision](../decisions/2026-12-25-the-coverage-reader-ends-a-dismissal-by-the-lines-it-cites.md) says what the reader does and why.

- `Judgements.dismissed` asks `DismissedCode`, the host's own module, whether a dismissal's lines are untouched and hold the sighting's, and `sharedDismissalHolds` whether its trigger is still met. `PresentChange.read` reads the line maps.
- The reader skips a dismissal record filed under another finding than its sighting's. `RecordedRound` refuses one through the same function, `sightedBy`.
- The five cases moved from [issue #757](https://github.com/melian-agent/melian/issues/757) are now in `coverage-reader-dismissals.test.ts`, on a real clone. Each asks the host and the reader about one dismissal and asserts the two answers equal.
- Failing first: 17 of the first 268 tests in the two files failed on the reader as it was.
- The first mutation run found a fail-open answer in the new code. An injection attempt whose lines nothing had looked up had no lines, and no lines are covered by any dismissal. `DismissedCode.now` now answers `undefined` there, and the reader asks only for lines it looked up.
- [The inventory](2026-12-25-issue-859-dismissed-lines-mutants.json) holds the 56 mutants in the three files with generated ones, each run by hand against one named test that passes unmutated: 55 killed, 1 equivalent.
