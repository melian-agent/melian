# Issue #805: eighth round on the owed-only decision

The `melian round` workflow's round on b3b94c5 set `melian/review` to failure on the host-limit finding alone. That finding and the probing-cost finding restate the maintainer's rulings of 2026-12-20, the first his "805 name host limit". No dismissal of either had been recorded when this entry was written.

This pass changes two things in [the decision](../decisions-archive/2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md), as the coordinator agreed:

- The readers table's row for a finding whose lens left the policy now matches the rule: a change to its cited file leaves it not reviewed, and a dismissal ends it. Four lenses found the stale row.
- `RecordedRound` also reads a round under the policy that applies when it reads, and reads it not reviewed when that answer still owes a file. A later round would owe that file anyway, since a file's coverage holds its policy digest. This awaits the maintainer's answer.
