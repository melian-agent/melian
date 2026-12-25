# A dismissal holds past a round that names a basis

For [issue #877](https://github.com/melian-agent/melian/issues/877), [pull request #898](https://github.com/melian-agent/melian/pull/898), after [the base-history entry](2026-12-24-issue-877-base-history.md).

[Pull request #858](https://github.com/melian-agent/melian/pull/858) ended every shared dismissal past a round whose account names a basis, since no reader could say which sightings such a round counts. This pull request reads a round at its basis, so it lifts that rule. `RecordedRound.read` now reads each such round, the one read and every one since the dismissal, at its own basis. A dismissal holds when every sighting of its finding those rounds carry meets its trigger and lies inside the lines it answered. It ends past a round that cannot be read there. `contents`, which is given no `melian/state`, still hands over no dismissal past such a round.

[Pull request #892](https://github.com/melian-agent/melian/pull/892) names each standing and open sighting by its lens record and the finding's hash. `carriedFrom` now takes the sighting with that hash. Before, it took every report of the finding the record held, so a probing record's closed planner report could be carried beside its open one. `answerGap` still asks only whose record an open sighting sits in, and its test holds a record with both reports and one of them open.

Two command-line tests used a dismissal with no kind as a rival. Since pull request #858 such a dismissal applies nowhere, so both tests passed without testing anything. The rival is now a dismissal of the same finding reported with evidence in another file, which has a slot of its own.
