# The coverage reader ends a dismissal by the lines it cites

[Issue #859](https://github.com/melian-agent/melian/issues/859), with [issue #794](https://github.com/melian-agent/melian/issues/794). [The decision](../decisions/2026-12-25-the-coverage-reader-ends-a-dismissal-by-the-lines-it-cites.md) says what the reader does and why.

- `Judgements.dismissed` asks `DismissedCode`, the host's own module, whether a dismissal's lines are untouched and hold the sighting's, and `sharedDismissalHolds` whether its trigger is still met. `PresentChange.read` reads the line maps.
- The reader skips a dismissal record filed under another finding than its sighting's. `RecordedRound` refuses one through the same function, `sightedBy`.
- The five cases moved from [issue #757](https://github.com/melian-agent/melian/issues/757) are now in `coverage-reader-dismissals.test.ts`, on a real clone. Each asks the host and the reader about one dismissal and asserts the two answers equal.
- Failing first: 17 of the 268 tests in the two files fail on the reader as it was.
