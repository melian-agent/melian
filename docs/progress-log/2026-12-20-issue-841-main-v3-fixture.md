# [Issue #841](https://github.com/melian-agent/melian/issues/841): the version 3 cases read records main wrote

[Pull request #847](https://github.com/melian-agent/melian/pull/847), for [issue #841](https://github.com/melian-agent/melian/issues/841).

The round on 12f54222a found that the two T22 cases built their version 3 lens record by laying `v: 3` over a record this build wrote, so no old writer stood behind them. They now load the two lens records main wrote at 7b247773f, from `test/fixtures/records-v3-main/`: one that sights a finding and one that sights nothing. The test files each under this file's changeset and leaves its payload as main wrote it. A version 3 record blocks the payoff whatever it sights, so the case that sighted an injection needs no injection of its own. With `records.older` removed from `InjectionVoids`, both cases fail; restored, both pass.

The other fix commits of this pass:

- 888f3e7a0 adds a case where one sighting of a finding is reverted and another is still changed. The file stays owed. It fails when a revert of any one sighting pays the finding off.
- fe11c40cf inlines the one-use present check and splits two sentences of the decision.

Mutants of fe11c40cf, enumerated over 888f3e7a0...fe11c40cf with `--claims-in packages/pipeline/src/coverage-reader.ts`, are in [the eighth inventory](2026-12-20-issue-841-fix-mutants-8.json). A scratch runner applied each and ran its named test alone, after that test passed unmutated, at fe11c40cf. All 8 were killed.

The context-revert question is with the maintainer, and the last pair of rounds waits for his answer.
