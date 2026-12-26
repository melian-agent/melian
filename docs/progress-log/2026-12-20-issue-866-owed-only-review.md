# Issue #866: a review with --owed-from runs each lens on its owed files alone

[Issue #866](https://github.com/melian-agent/melian/issues/866) builds the review's first part of [the decision that a round acts on the answer it rebuilt](../decisions-archive/2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md), stacked on [pull request #857](https://github.com/melian-agent/melian/pull/857).

- `melian review --owed-from dir:<path>|git:<remote>` computes the owed answer, as `melian coverage` does, and refuses a store when the base's root `melian.yaml` does not write `trust.writers: true` out.
- `--plan` with `--expect-plan` checks the plan in six steps, each with its own refusal test, and acts on the answer computed now.
- Each lens variant runs on only the files the answer owes it. A lens name with no owed variant records `skipped` with the cause `covered`. Static checks always run.
- The answer's hash joins each lens run's request, so another answer asks every lens and the verifier again.
- With no plan, a resume reads a `git:` store at the commit its first attempt read. The commit is kept in `melian.owed-read`, a working-state document, until the review decides.
- It refuses a range whose head is checked out, before any check or record, since that range's lens records name no policy commit.
- A range with several merge bases reads no store and is reviewed in full. A named plan is still checked against the revision first, and the output names how many merge bases there are.
- Until [issue #861](https://github.com/melian-agent/melian/issues/861) carries standing findings into a round, a store holding one is refused, by option (c) of the guard question. That issue removes the refusal.

Out of scope, as the brief sets: the verifier's `carried` and `relied`, the account's basis, and the host verdict.

The inventory, [2026-12-20-issue-866-mutants.json](2026-12-20-issue-866-mutants.json), lists the range from [pull request #857](https://github.com/melian-agent/melian/pull/857)'s head 11dc00e to this branch's head. It claims every generated mutant in ten files: `commands.ts`, `coverage.ts`, `main.ts`, `owed-answer.ts` and `record-source.ts` in the CLI, and `change-lenses.ts`, `coverage-plan.ts`, `lens-request.ts`, `owed-read.ts` and `review.ts` in the pipeline. `git-record-store.ts` and `repository.ts` are left to [issue #860](https://github.com/melian-agent/melian/issues/860), which owns the proof of `readAt`.

- Of 541 claim-owing mutants, a scratch runner first found 467 killed by an existing test.
- Of the 74 that survived, 48 now fail a test written for them. They cover the pull request path's store check, a `git:` store read with a plan or with no branch, and the closing of each store. They also cover the plan schema's field shapes, a renamed file's head path, and the load of the plan's schema and of the owed-read document.
- 26 are equivalent, each with a one-line reason.
- At head 1c19c7d, each of the 515 kills was run against its named test alone: exactly one test collected, passing unmutated and failing mutated.

## Fix pass on the first reviewed head

The three reviews of f8bae3a ran together: Codex's adversarial review, the Opus review of record, and a full own-build round. The fixes:

- 44dfe0247: a `git:` store is read at a plan's commit, or a kept one, only while the branch's tip holds no record of the changeset that commit lacks. A plan is refused otherwise, and a resume reads the tip. Before, a plan or resume replayed after a blocking finding landed read the old commit and passed beside it.
- d240a8991: every review that decides drops the kept commit, one without `--owed-from` included.
- 00525bbbb: `--owed-from` refuses `--records` until [issue #860](https://github.com/melian-agent/melian/issues/860)'s account names the answer's basis, since a reader and the relay refuse a covered skip with no basis. The one-store check follows links.
- An owed answer with a row no selected lens variant covers is refused before any check, naming the row, since no narrowed run would read that file. The reader keys rows by the review's own selection, so none arises today; [issue #875](https://github.com/melian-agent/melian/issues/875) may widen the selection to cover such a row. The rename fix's builder found it, through the coordinator.
- 29c898ec5: a test pins that a moved file's old path is never another changed file's head path, so two renames cannot collide in `narrowed`.

- d38b10d76 pins what the fix commits' mutation run found untested. A failure to read a kept or planned commit escapes as itself, a plan made at the tip reads, and one landed record reads in the singular.
- The fix-range round over f8bae3a...d38b10d found nothing blocking. 6bb68af31 pins that a review which decided and then failed drops the kept commit. 87b3bb82f resolves a store's path walking down from its root, since a deep path that did not exist ran the check out of stack. It also says in the help that `--owed-from` writes no records yet.

Each fix began with a failing test, run at f8bae3a first.

The fix commits' inventory, [2026-12-20-issue-866-fix-mutants.json](2026-12-20-issue-866-fix-mutants.json), lists the range f8bae3a...1ec1c77e1 and claims every generated mutant in `commands.ts`, `main.ts`, `owed-answer.ts` and `record-source.ts` in the CLI, and `change-lenses.ts` in the pipeline. Of 102, a first run at 7d28f17fd left 12 survivors, which led to d38b10d76's tests and to dropping a guard only a `git:` store's review reached. At 1ec1c77e1 each of the 97 killed or new-test claims ran alone against its named test: it collected one test, which passed unmutated and failed mutated. Five are new-test claims and five are equivalent, each with a one-line reason. Every worktree's sources were clean after the runs.

The delta round over d38b10d...30a9af814 found nothing blocking or to acknowledge. Of its five advisories, 0b5daed2d answers three: it hands `join` the unread parts as one string, past V8's argument limit, and starts the walk at the root unresolved. It also adds a test that tells two existing stores apart. The other two split long sentences. Its one mutant, in [2026-12-20-issue-866-delta-mutants.json](2026-12-20-issue-866-delta-mutants.json), ran alone against its named test and was killed.

What this gives up:

- A finding that fell while its lens variant still owes a check, by the coverage reader's `changedFinding` debt, is not enforced by the review. Its lens reruns on the owed file, as a full review's would, but nothing checks the round's records clear the debt. The host verdict, out of this issue's scope, closes it, under "One rule for every sighting" in [the decision's judgement section](../decisions-archive/2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md#what-a-judgement-applies-to).
- A review whose every lens is covered runs no lens task, as a review with no lenses always has. No new path reaches it.
- The freshness check reads the tip in a second fetch after the commit's ancestry check. A rewrite of `melian/state` between the two could pass both. That is safe only while a ruleset keeps `melian/state` from force pushes and deletion. The branch then only grows, so a record landed in between is on the second tip, where the check sees it. The `melian round` workflow's record job checks that ruleset before it relays. A host review with `--owed-from` checks nothing, so on a host the limit is as wide as the remote's own rules allow.
