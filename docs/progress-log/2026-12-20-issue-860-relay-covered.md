# Issue #860: the relay backs a skip as covered from melian/state

[Issue #860](https://github.com/melian-agent/melian/issues/860), part (a1) of [the owed-only round decision](../decisions/2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md), on [pull request #871](https://github.com/melian-agent/melian/pull/871).

`melian records relay` now relays a round that skips a lens as covered only when the store's own answer backs the skip. `RelayBatch` asks for that answer only when the account holds such a skip, so every other batch relays as before. It refuses the batch when:

- the account names no basis, as every version 3 account and every account (a1) writes, or rests on a directory store;
- the basis's policy commit is not the base the gate approved;
- the batch holds a lens record of a lens it skips as covered;
- the basis commit is off `melian/state`'s history, or the changeset's records there are not the tip's leaving out the batch's own, so a repeated relay still passes.

The CLI computes the answer from the records at the basis alone, under the basis's policy, through `CoverageReader`. `CoverageAnswer.covered` names the lenses with no owed row, and none for a head with no merge base. The policy computation moved from `melian coverage` into `ReviewSource.filePolicies`, which both commands call.

Limit: the relay compares the basis with the tip it reads before adding, not the tip `add` lands on. A record of the changeset that lands between the two is not caught. One pull request's rounds relay one at a time, so on Actions nothing else writes the changeset in between.

Hand mutants, run at this commit against their named tests: four in `packages/cli/src/relay.ts` (the tip comparison, the batch's own records, the off-history answer, and the covered names) and eight in `packages/pipeline/src/record-relay.ts`, all killed. Two survivors were redundant guards, a status test the schema already gives and a version test the `basis` field already gives; the code now drops both. The full version 2 inventory for the pull request comes with its last trust and durability commits.
