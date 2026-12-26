# A dismissal holds past a round that names a basis

For [issue #877](https://github.com/melian-agent/melian/issues/877), [pull request #898](https://github.com/melian-agent/melian/pull/898), after [the base-history entry](2026-12-24-issue-877-base-history.md).

[Pull request #858](https://github.com/melian-agent/melian/pull/858) ended every shared dismissal past a round whose account names a basis, since no reader could say which sightings such a round counts. This pull request reads a round at its basis, so it lifts that rule. `RecordedRound.read` now reads each such round, the one read and every one since the dismissal, at its own basis. A dismissal holds when every sighting of its finding those rounds carry meets its trigger and lies inside the lines it answered. It ends past a round that cannot be read there. `contents`, which is given no `melian/state`, still hands over no dismissal past such a round.

[Pull request #892](https://github.com/melian-agent/melian/pull/892) names each standing and open sighting by its lens record and the finding's hash. `carriedFrom` now takes the sighting with that hash. Before, it took every report of the finding the record held, so a probing record's closed planner report could be carried beside its open one. `answerGap` still asks only whose record an open sighting sits in, and its test holds a record with both reports and one of them open.

Two command-line tests used a dismissal with no kind as a rival. Since [pull request #858](https://github.com/melian-agent/melian/pull/858) such a dismissal applies nowhere, so both tests passed without testing anything. The rival is now a dismissal of the same finding reported with evidence in another file, which has a slot of its own.

A round can also leave an earlier sighting open that no verifier can judge. A dismissal made after the round now closes it there too, when it holds and the sighting stands, by the coordinator's reading that [the decision](../decisions-archive/2026-12-24-a-basis-policy-is-on-the-base-history.md#what-a-later-dismissal-closes) records. Its test failed first with `leaves finding ... undecided while ... stays open` where it wants the round passed. Two neighbours passed before and after: a dismissal that answered other lines, and a fallen sighting, close nothing.

The reader also dropped its guard against a static check's sighting at the basis, with that guard's test. The coverage reader counts lens sightings alone, so the case cannot happen.

The proof found two gaps in the tests, each on a trust guard. Nothing checked that a dismissal closes only its own finding's open sighting, nor that a round's own sighting stays out when its account leaves its run out. Both have a test now, and each fails with its guard removed.

## Mutation proof

[The inventory](2026-12-25-issue-877-mutants.json) lists every mutant of the range and claims those in the two files that guard trust, `recorded-round.ts` and `commands.ts`. 320 are killed and 14 are equivalent, each with its reason. Each killed mutant was applied alone and run against its named test alone, which passed unmutated first. The runs were at 657fa20f7 and 976eef07a. 244 claims from the first run were carried to the second by git's line map, with the mutant's text unchanged and outside the two functions the second commit edited; the other 90 ran again there. This inventory replaces the partial run that the pull request's description first reported at f7b956145, before the reader took sighting names.
