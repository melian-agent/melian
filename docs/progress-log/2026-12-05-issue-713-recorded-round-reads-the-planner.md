# Issue 713, first pull request: a recorded round reads the planner's source it accepts

Builder agent: a fix pass on [pull request #714](https://github.com/melian-agent/melian/pull/714), for the own-build round's design finding `b282aacee60ea123` on the first reviewed head, `96d5f61a5`. The coordinator chose the fix on 2026-12-05 as a matter of approach.

Problem: the record checks accepted a planner's sighting, but two readers on the recorded-round path still listed each run under its own source alone. A build holding this change but not [issue #713](https://github.com/melian-agent/melian/issues/713)'s second pull request would read that pull request's records into a verdict that differs from the writing host's, where today's build refuses them.

- `lensSources(name, version, level)` in `packages/pipeline/src/lens-tools.ts` returns a run's source and, at a level, its planner's.
- `verifyingAt` in `packages/pipeline/src/recorded-round.ts` keys every source `lensSources` returns, so a planner's unverified finding at a level that does not verify is capped, as the writing host caps it.
- `configsFor` in `packages/pipeline/src/configurations.ts` lists every such source as a lens variant, so a planner's finding resolves and fingerprints as its run's does, a moved file's included.

Both new tests failed on `1e3f272e2`, whose code is the first reviewed head's, for the reported reasons, and pass after the fix:

- `packages/pipeline/test/recorded-round.test.ts`, "is capped as on the host when a probing run's planner alone reported it, at a level that does not verify": the finding read `acknowledge` where the host caps it at `advisory`.
- `packages/pipeline/test/configurations.test.ts`, "is the same for a probing planner's report of a moved file as for its run's, and resolves alike": the fingerprints were `3:f2562c04e4f72161` and `3:d4c4702eb7533cb3`.

One existing assertion changed with the fix: the variants `configsFor` lists may now end `@planner`.

The same pass links the decision's bare issue number, splits the long sentences the round flagged, and adds the decision's two `Amends:` edges.

## Mutants

All three changed source files guard trust or durability, since they decide what a recorded round blocks. `melian mutants list 1e3f272e2...0a222b495 --claims-in` each of them `--json --all` lists 15 mutants: 10 generated and 5 string literals the configuration ignores. A scratch runner applied each generated mutant at `0a222b495`, checked the text it replaced, and ran candidate tests alone, each collecting exactly one test that passed unmutated. All 10 were killed:

- 7 by the configurations test of a planner's moved file, among them every mutant that drops the planner's source or its variant.
- 2 by "resolves a report under the variant that made it", which kills a planner's source for a run with no level.
- 1 by the recorded-round test of a planner's sighting alone, which kills the dropped `verifies.set`.

The inventory is [2026-12-05-issue-713-recorded-round-reads-the-planner-mutants.json](2026-12-05-issue-713-recorded-round-reads-the-planner-mutants.json).

The coordinator's host round on `17aa56413` asked for a test that a planner's finding at a level that verifies stays uncapped. "is not capped when a probing run's planner alone reported it, at a level that verifies" reads a second review's unjudged P1 at careful with the planner as its only reporter, and expects `block`. Under the coordinator's mutant, `version?.endsWith('@planner') ? false : declared.verify` in `verifyingAt`, it read `advisory` and failed; unmutated it passes, alone, as the one test collected. The two planner tests share a helper, `plannerAlone`, that rewrites a round's sighting as the planner's.

The coordinator's host round on `22ef5167d` found that the reopen fixture lacked the planner's report it claims. `capture.mjs` had the planner report `unconfined-read`, a rule `trust-boundary` does not have, so `report_finding` refused it and `recorded.json` held the prober's finding alone. The planner now reports `path-traversal` and the prober `secret-exposure`. The verifier's replies each read their own conversation, since it holds one per finding. The script throws, and writes nothing, when the review refuses any scripted tool call: with the old rule it failed with "the review refused 1 scripted tool calls". It was captured again with main's own code at `6b35bc527`. A new test, "holds the planner's report from reading and the prober's report resting on its probe", failed on the old fixture, which held only `path-traversal: load reads any path`, and passes on the new one.
