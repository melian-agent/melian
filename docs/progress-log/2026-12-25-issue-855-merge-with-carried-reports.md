# Issue 855: the fix check merged with carried reports

For [issue #855](https://github.com/melian-agent/melian/issues/855). [Pull request #907](https://github.com/melian-agent/melian/pull/907) changed the coverage reader while [pull request #902](https://github.com/melian-agent/melian/pull/902) was in review. Both edit `packages/pipeline/src/coverage-reader.ts`, so the merge of `main` needed new code. No rule of one contradicts a rule of the other.

## Where the two rules meet

- **An injection attempt stops every fix check, whatever a deeper run made of it.** The reader now drops a quick run's report once its escalated run settled it. The fix check asks the full list, dropped reports included.
- **The answer names a fix check among the records it relied on.** When a check closes a report or ends a debt, `relied` holds the checking lens record, the verification and the rounds that name them. It also holds a dismissal that lifts an injection attempt, since no check counts without it.
- **A confirmed check closes a report that is advice**, as a verifier's judgement does.
- **A fallen report that was advice owes nothing**, so no check is asked about it.

`FindingPair` in core replaces the reader's `SightingName`, which named the same two fields.

One question went to [issue #895](https://github.com/melian-agent/melian/issues/895#issuecomment-8057403591): what counts when a run answers "fixed" and the deeper run it moved on to still holds the finding.

## Mutation proof

The merge's own code is the lines that differ from both parents, all in `coverage-reader.ts`. The enumerator lists 28 mutants on them, taken as those it finds both over `05845ade4...fd226b1c9` and over `eff93b526...fd226b1c9`. It has none that swaps one list for another, so 12 more were written by hand, such as one that reads the shortened list for injections. Each of the 40 fell to its named test run alone, and each test passed unmutated first.

| Test in `coverage-reader.test.ts` | Generated | By hand |
| --- | --- | --- |
| a confirmed fix check ends a fallen sighting's debt > beside an escalated run, and a report that stays advice > closes a standing report no verifier follows, which is then no advice | 0 | 1 |
| a confirmed fix check ends a fallen sighting's debt > beside an escalated run, and a report that stays advice > lets no check end anything while a quick run its escalated run settled met an injection | 0 | 1 |
| a confirmed fix check ends a fallen sighting's debt > ends the debt when the verifier refutes the earlier finding at the code the check rests on | 3 | 0 |
| a confirmed fix check ends a fallen sighting's debt > the changeset > lets a check end the debt once a dismissal lifts the fallen injection | 2 | 0 |
| a confirmed fix check ends a fallen sighting's debt > the changeset > lets no check end anything while an unlifted injection has fallen | 7 | 0 |
| a confirmed fix check ends a fallen sighting's debt > the records the answer relied on > name a check that ends a fallen report's debt, and no claim that leaves it | 0 | 1 |
| a confirmed fix check ends a fallen sighting's debt > the records the answer relied on > name the checking run and its confirmation, with the round that names them, though that run covers nothing | 3 | 1 |
| a confirmed fix check ends a fallen sighting's debt > the records the answer relied on > name the dismissal that lifts an injection a record no round names flags, only beside a check | 5 | 1 |
| a fixed report in a version 5 record > voids every read of its run when it flags an injection attempt | 0 | 1 |
| a report from a level no verifier follows is advice, which no later round's verifier is asked about > is closed by a claim that names it, or by a dismissal | 1 | 0 |
| a report from a level no verifier follows is advice, which no later round's verifier is asked about > leaves it standing and closed, with no candidate | 1 | 0 |
| a report from a level no verifier follows is advice, which no later round's verifier is asked about > leaves nothing to check once its file changes, and once its lens leaves the policy | 0 | 1 |
| an escalation's quick run counts only the findings its escalated run left standing (issue 790) > still voids the runs shown an injection a quick run met and its escalated run dropped | 2 | 1 |
| the records an answer relied on > names no claim on a report whose lens has left the policy, since only a dismissal closes it | 0 | 1 |
| the records an answer relied on > names the dismissal that applies to a finding, and not one that no longer does | 1 | 1 |
| the records an answer relied on > names the lens record of a standing finding and its claim's record, and neither once its file changes | 3 | 2 |
