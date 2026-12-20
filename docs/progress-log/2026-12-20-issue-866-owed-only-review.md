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

The inventory, [2026-12-20-issue-866-mutants.json](2026-12-20-issue-866-mutants.json), lists the range from #857's head 11dc00e to this branch's head. It claims every generated mutant in ten files: `commands.ts`, `coverage.ts`, `main.ts`, `owed-answer.ts` and `record-source.ts` in the CLI, and `change-lenses.ts`, `coverage-plan.ts`, `lens-request.ts`, `owed-read.ts` and `review.ts` in the pipeline. `git-record-store.ts` and `repository.ts` are left to [issue #860](https://github.com/melian-agent/melian/issues/860), which owns the proof of `readAt`.

- Of 541 claim-owing mutants, a scratch runner first found 467 killed by an existing test.
- Of the 74 that survived, 48 now fail a test written for them: the pull request path's store check, a `git:` store read with a plan or with no branch, the closing of each store, the plan schema's field shapes, a renamed file's head path, and the load of the plan's schema and of the owed-read document.
- 26 are equivalent, each with a one-line reason.
- At head 1c19c7d, each of the 515 kills was run against its named test alone: exactly one test collected, passing unmutated and failing mutated.
