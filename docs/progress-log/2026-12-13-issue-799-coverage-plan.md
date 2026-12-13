# Coverage writes the plan a round acts on

Part 1 of the owed-only round for [issue #775](https://github.com/melian-agent/melian/issues/775), built for [issue #799](https://github.com/melian-agent/melian/issues/799) and stacked on [pull request #804](https://github.com/melian-agent/melian/pull/804). [The decision](../decisions/2026-12-13-a-plan-names-what-it-was-computed-from.md) says what the plan names and why. The dismissal rule (R3) moved to [issue #807](https://github.com/melian-agent/melian/issues/807), by the coordinator's answer of 2026-12-13; that answer is not a ruling.

- **15e9a232d.** An account's filled skip now states its cause, so a reader can tell a lens that owed nothing from one that failed to run. The account payload is version 3. A version 2 account, from a fixture `main`'s own build wrote, still reads.
- **18b5a71e4.** A lens whose floor for a file is `skip` owes that file nothing, and each coverage row names the level it is owed at.
- **601256370.** Merge bases are counted with grafts off, as replacement refs already were.
- **67d932c0a.** `melian coverage --records git:<remote>` reads the shared records from that remote's `melian/state` branch and pushes nothing.
- **a41a72ae8.** `melian coverage --plan <file>` writes the answer as a plan in canonical JSON, refuses a file that exists, and writes nothing when the head shares no history with its base.
- **46b05d1b7** and **a8ca56a2d.** The R3 decision left this branch, and the design, the plan and the skills say what `--plan` and `--records git:` give.
- **1e38c5b15.** The CLI's usage lists both options, and two tests expect a row's level and a skip's cause.
- **488ffab4b**, **5462534c1** and **9872deae9.** Tests for the mutants that survived the first run.

The inventory is [2026-12-13-issue-799-mutants.json](2026-12-13-issue-799-mutants.json), from `melian mutants list f95fd6e5a...HEAD` at 9872deae9. Ten changed files guard trust or durability. Seven carry mutants and are named with `--claims-in`:

- `cli/src`: `coverage.ts` and `main.ts`.
- `core/src`: `changeset.ts` and `record-payloads.ts`.
- `pipeline/src`: `coverage-reader.ts` and `review-records.ts`.
- `state-git/src`: `git-record-store.ts`.

The other three carry none: `policy-digest.ts` changed a type and passes a value straight on, and `record-relay.ts` and `recorded-round.ts` changed only type annotations.

It claims all 210 mutants in those files:

- 191 killed by an existing test;
- 13 killed by a new test;
- 6 equivalent, each with its reason.

A scratch runner applied each mutant at a8ca56a2d, checked the source text it replaced, and ran its named test alone, which passed unmutated first and collected exactly one test. 191 were killed there. Seven `main.ts` mutants were rerun at 5462534c1, because the only test that failed for them was one that also failed unmutated. The 13 new-test kills were run by hand at the commit that added each test. Only `main.ts` source changed after a8ca56a2d, by two usage lines, and each of its 51 rows was checked against the moved source text.

## The first own-build round

Melian's own build reviewed the branch over the parent's head, `bf7417498`, at `7fd9ae91b`: 22.6 minutes, $22.95, four acknowledge findings and no block. Each fix began with a test:

- `Changeset.resolve` found a three-dot range's base with a grafts file applied, while the merge-base count did not, so a grafts file could give the plan an empty diff. The test failed on the base it resolved, and passes now that the resolve runs with no grafts file. A second test pins replace refs off for both reads.
- The plan decision said a plan holds no file text. A candidate's finding carries its snippets, and the decision now says so.
- A plan test now names the policy's commit, tier and floor where the policy is the base branch's tip. It fails on each of the three mutants the round named.
- A plan test now names the verifications that confirmed one finding and refuted another. It waits on the reader reading verification payload version 5, which [pull request #804](https://github.com/melian-agent/melian/pull/804) owes; with that read patched in for the run, it passes, and it fails with either list emptied.

[The fix pass's inventory](2026-12-13-issue-799-fix-mutants.json) lists the three mutants of the resolve's change: two killed by the new test, run by hand, and one equivalent, since an empty grafts path also turns grafts off.

## The second fix pass

The second round of reviews, at `f97ed0f64`, raised a P2 in the review of record, a block and five acknowledges in the Actions round, five acknowledges in the own-build round, and one Codex finding. The coordinator chose the approach for each. Each fix began with a failing test.

- An account could fill a check that one of its round's records already held, so the filled entry chose which of the two the tier's skips read. Both readers now refuse it: the relay with the code `filledRecorded`, and a recorded round's reader with a refusal of its own. A review fills only what no record holds, so no honest round is refused.
- `melian coverage --plan` refuses a two-dot range, which names no merge base to check, by the maintainer's ruling of 2026-12-13 in the coordinator's session. The message names the three-dot form.
- `--plan` refuses a path inside the checkout, compared after both sides resolve their links, so a committed link that leads outside still counts as inside.
- The plan decision now says the reader also refuses another policy commit, tier or floor, and that a pair whose floor is `skip` stays with triage in an owed-only round.

These read an account's `filled` entries, and each is tested against every kind of record a filled entry could contradict: a check record, a lens record's check, a verification record's check, and another filled entry.

- The relay's facts and a recorded round's reader read each entry's cause; both now refuse a contradiction.
- The relay's list of check names reads names only, for the other-check rule.
- The payload's version check, the writer in `review-records.ts` and the producer, `TierAccount.filled`, write or validate entries and read no record beside them. The producer fills only names no record holds.

[The pass's inventory](2026-12-13-issue-799-fix2-mutants.json) claims all 50 mutants of `record-relay.ts`, `recorded-round.ts` and `coverage.ts` over `b367b29ae...d9e4fe224`:

- 46 killed by an existing test;
- 2 killed by a new test, run by hand at the commit that added it;
- 2 equivalent, each with its reason.

A scratch runner applied 39 at `072e13a1d` and 11 at `d9e4fe224`, where a cut operand had moved line 140's columns, checked the text each replaced, and ran its named test alone, which passed unmutated first and collected exactly one test. One kill was run by hand, since the runner named its test wrongly.
