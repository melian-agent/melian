# The coverage reader ends a dismissal by the lines it cites

[Issue #859](https://github.com/melian-agent/melian/issues/859), with [issue #794](https://github.com/melian-agent/melian/issues/794). [The decision](../decisions/2026-12-25-the-coverage-reader-ends-a-dismissal-by-the-lines-it-cites.md) says what the reader does and why.

- `Judgements.dismissed` asks `DismissedCode`, the host's own module, whether a dismissal's lines are untouched and hold the sighting's, and `sharedDismissalHolds` whether its trigger is still met. `PresentChange.read` reads the line maps.
- The reader skips a dismissal record filed under another finding than its sighting's. `RecordedRound` refuses one through the same function, `sightedBy`.
- The five cases moved from [issue #757](https://github.com/melian-agent/melian/issues/757) are now in `coverage-reader-dismissals.test.ts`, on a real clone. Each asks the host and the reader about one dismissal and asserts the two answers equal.
- Failing first: 17 of the first 268 tests in the two files failed on the reader as it was.
- The first mutation run found a fail-open answer in the new code. An injection attempt whose lines nothing had looked up had no lines, and no lines are covered by any dismissal. `DismissedCode.now` now answers `undefined` there, and the reader asks only for lines it looked up.
- [Pull request #902](https://github.com/melian-agent/melian/pull/902) changed the same file, and its head was merged in before the first reviews. Its fixed reports can flag an injection attempt too, and one that no dismissal lifts stops every fix check. The reader now follows those attempts' lines as well. Two of its tests now say that the lifted attempt's lines did not change, and one also asserts that an edit inside them ends the lift.
- The first reviews ran on `e908eb2ac`. The review of record found a regression: two dismissals of one finding on different lines, and the later one ended the earlier. Failing first: three new tests failed there, two for that rule and one for a read that ran past its deadline. The other new tests hold what the reviews found untested, and use the trigger a real lens records.
- A round on those fixes alone found that a dismissal made again on fewer of the same lines left the first in force. Its test failed there and passes now.
- [The inventory](2026-12-25-issue-859-dismissed-lines-mutants.json) holds the 88 mutants of the changed code, each run against one named test: 85 killed and 3 equivalent. Those of the first head ran at `4508fa354`, and those of the fixes at the commit that made each.
