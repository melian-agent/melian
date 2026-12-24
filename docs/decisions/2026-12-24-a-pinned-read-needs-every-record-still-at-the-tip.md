# A pinned read needs every record still at the tip

Amends: [the decision that a round acts on the answer it rebuilt](2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md), its freshness rule for a plan's commit and a resume's kept commit

Choice: a review reads a `git:` store at a plan's commit, or at a resume's kept commit, only while the branch's tip holds exactly the changeset's records that commit holds. The decision required that every record of the changeset at the tip also be at that commit. This adds the converse: every record of the changeset at that commit must still be at the tip. When either fails, a plan is refused as stale, and a resume reads the store at the tip instead.

Why: the coordinator chose this on 2026-12-24, as its own decision and not a ruling, from a finding of [pull request #874](https://github.com/melian-agent/melian/pull/874)'s rounds on 68670392a. Records only grow on `melian/state`, so a record leaves the tip only when a writer disposes of the changeset or retires it. A disposal removes a changeset's records for good. Under the rule as written, a disposal made after the plan's commit left the tip with no record the commit lacked. So the review acted on the records the writer had withdrawn, and could skip every lens as `covered` on them. The relay refuses such a round's basis later, but the review's verdict has already been printed.

For example, `melian coverage #7 --records git:origin --plan p.json` reads commit C, whose records cover every file. A writer disposes of changeset 7's records, leaving tip T. Before this choice, `melian review #7 --owed-from git:origin --plan p.json` read C and skipped every lens. Now it refuses: "the plan is stale: 2 records of the changeset left melian/state after C, the plan's commit".

Tests in `owed-review.test.ts`: a plan is refused once the changeset was disposed after its commit, and a resume reads the tip once the changeset was disposed after the commit it kept. A plan or a kept commit is still read when the branch moved on to a later commit holding the same records of the changeset.
