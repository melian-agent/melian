# The first reviewed head's findings, fixed

For [issue #877](https://github.com/melian-agent/melian/issues/877), [pull request #898](https://github.com/melian-agent/melian/pull/898). The first reviewed head is fa3061d29. [The report](https://github.com/melian-agent/melian/pull/898#issuecomment-8054486168) lists each review and finding.

## Each report is judged on its own

One lens can report a finding twice, in two rounds. `mergeSightings` holds one report and one claim for each producer, and the reader let the one with the higher record ID stand. So a milder report, or a refuted one, could hide a confirmed P1, and which did depended on a hash. The review of record and both Melian rounds found it. The reader now pairs each report with the claim whose `from` names it. Where one producer reported a finding more than once, the report that resolves most strictly under the round's policy stands. The answer leaves a finding's refutations out while another claim confirms it, so the reader takes a refutation it does not list only where no dismissal could have closed that report.

The test runs each pair of judgements twice, with the first report's record ID the lower and then the higher. Before the fix, three of the first eight cases failed. A second test showed that the round's own confirmed or refuted P3 could hide an earlier P1 the same way.

The mutation proof then found a fault in the fix itself. A finding's own resolution does not read a refutation: adjudication leaves a refuted finding out afterwards. So a refuted P0 outranked a confirmed P1 and hid it. A refuted report now asks for nothing, unless a trust lens's floor still wants a person's read, and the test runs both cases in both orders.

## What the round's own account selects

The account's producers select the round's own reports. They selected the carried ones too, so a round that kept its quick run for one finding could lose an earlier quick finding, or read as decided under another policy. Carried reports now stand whatever the round ran, and admit none of the round's own that its account dropped.

## History and the store

- A policy commit must be one the base's branch was once at, by the coordinator's reading [the decision](../decisions-archive/2026-12-24-a-basis-policy-is-on-the-base-history.md) records. The check ignores a grafts file, as every other history read does.
- `GitRecordStore.readAt` takes the tip an earlier read gave, so a round and its basis come from one state of the branch.
- Each round's basis is read once for all the rounds a command reads, where it was read again for each. A basis policy that does not load stops its own round alone.
- Each round read from a `git:` store names the GitHub repository its records came from. For a pull request the store must be that repository, by the check [pull request #906](https://github.com/melian-agent/melian/pull/906) gave `coverage`, which both commands now share as `RecordSource.ofTarget`. A directory store still asks GitHub nothing.
- The hint to dismiss again named a command that a `git:` store refuses. It now says that no command shares a dismissal there yet.

## Tests that proved too little

The older base commit in the command's test held the same policy as the base, so the test passed under either. It now holds a policy that runs no lens. A dismissal is now tested against two carried reports of which it answered one, and past a later round that carries a report on other lines or for another trigger. [The first entry](2026-12-21-issue-877-basis-reader.md) says both test files rebuild the answer after the local copy is deleted; only `findings-basis.test.ts` does.

## Advice

[Pull request #907](https://github.com/melian-agent/melian/pull/907) merged while this was in review, and changed what the reader rests on. By [its decision](../decisions-archive/2026-12-25-a-quick-report-stays-advice.md), a report from a level no verifier follows stays advice: it leaves a finding decided though nobody judged it. This reader took every report of a decided finding as closed. It could so have read a lapsed refutation of advice as current, and it blocked on advice. A carried report now knows whether the answer calls it advice. Advice is capped at advisory, never stands before a report of its own lens and level that asks for more, and owes no judgement when this round's verifier was asked about its finding. A finding that holds an unjudged deeper report beside advice still owes one.
