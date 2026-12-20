# Issue #866: a review with --owed-from runs each lens on its owed files alone

[Issue #866](https://github.com/melian-agent/melian/issues/866) builds the review's first part of [the decision that a round acts on the answer it rebuilt](../decisions/2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md), stacked on [pull request #857](https://github.com/melian-agent/melian/pull/857).

- `melian review --owed-from dir:<path>|git:<remote>` computes the owed answer, as `melian coverage` does, and refuses a store when the base's root `melian.yaml` does not write `trust.writers: true` out.
- `--plan` with `--expect-plan` checks the plan in six steps, each with its own refusal test, and acts on the answer computed now.
- Each lens variant runs on only the files the answer owes it. A lens name with no owed variant records `skipped` with the cause `covered`. Static checks always run.
- The answer's hash joins each lens run's request, so another answer asks every lens and the verifier again.
- With no plan, a resume reads a `git:` store at the commit its first attempt read. The commit is kept in `melian.owed-read`, a working-state document, until the review decides.
- It refuses a range whose head is checked out, before any check or record, since that range's lens records name no policy commit.
- A range with several merge bases reads no store and is reviewed in full. A named plan is still checked against the revision first, and the output names how many merge bases there are.
- Until [issue #861](https://github.com/melian-agent/melian/issues/861) carries standing findings into a round, a store holding one is refused, by option (c) of the guard question. Issue #861 removes that refusal.

Out of scope, as the brief sets: the verifier's `carried` and `relied`, the account's basis, and the host verdict.

Every claimed mutant of this pass's trust and durability code was run by hand against its named test. The pull request's report lists them.
