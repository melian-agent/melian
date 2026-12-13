# Issue #799: coverage writes the plan a round acts on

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
