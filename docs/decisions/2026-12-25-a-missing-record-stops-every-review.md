# A missing record stops every review

Amends: [STORAGE-27](2026-12-26-delta-review-is-coverage-by-file-content-computed-from-records.md), what it holds of [the coverage reader's rules](../decisions-archive/2026-12-12-coverage-reader-rules.md): when a run covers a file
Amends: [STORAGE-31](2026-12-26-a-fixed-findings-file-stays-owed-until-a-check-confirms-it.md), what it holds of [a fix and its doubt share one finding key](../decisions-archive/2026-12-24-a-fix-and-its-doubt-share-one-finding-key.md): "What this gives up", its paragraph on a doubt whose own record is lost

Choice: while any record of a changeset names another that the store does not hold, no review of the changeset counts, so every file is owed. The coordinator proposed this rule on 2026-12-25 for [issue #905](https://github.com/melian-agent/melian/issues/905) and [issue #930](https://github.com/melian-agent/melian/issues/930) together. It is the coordinator's choice, not a ruling.

## Problem

A review stores its findings and judgements as records, and a record can go missing. `CoverageReader` answered from what was left, and never said that anything was gone. Three things could be lost that way:

1. **A finding.** A lens reports a problem, the author edits the file, and a later run of the lens says nothing. With the finding's record lost, the file read `covered`.
2. **A judgement.** One verifier refuted a finding and another confirmed it. With the confirmation lost, the finding read refuted.
3. **A doubt.** A verifier confirmed a fix and another doubted it. With the doubt lost, the finding closed.

## The rule

The reader asks each record of the changeset which others it names, through core's `recordsNamed`. An ID the changeset does not hold is missing. While one is, each row is owed for the reason `missingRecord`, beside any other. Where no lens owes a file a read there is no row, so the answer also says it itself: `CoverageAnswer.stopped` gives why no review counts, and `covered` and the stored-round reader both ask it.

- **It covers the whole changeset**, because nobody can say which file or finding a lost record was about.
- **It has the shape of [the rule on planted text](2026-12-25-an-unanswered-report-of-planted-text-stops-every-review.md).** Both say that no review counts yet, and why.
- **A test holds the list of fields.** Three reviews in a row each found one more field that a list kept by hand had left out. Each field that holds a record ID now carries a mark in its schema. A test walks every payload schema the checks use, and fails when a marked field has no rule. One name sits outside a payload: a telemetry record is keyed by its round.
- **It is derived each time and never stored**, so it lifts when the record comes back.
- **`melian coverage` names each missing record, the record that names it, and what to do**, in text and in JSON under `missing`. A plan's rows hold the reason and the record that names it, so a plan with no row says nothing of it. No review acts on a plan alone.

Some names are left out, since a store may rightly lack what they name:

| Name | Why it is left out |
| --- | --- |
| The rounds and `frontier` a dismissal lists | Its writer may have read another store |
| The records a `dir:` basis lists | Its writer read a store of its own |
| The dismissals a verifier was shown | A host may keep one to itself |
| What a record supersedes | The shared record decision lets it be absent |

## When a record is gone for good

Reading the files again does not help, because an older record still names the lost one. The way out is a full review, without `--owed-from`. It decides by itself and does not read this answer. So a lost record costs the saving, never the merge. [Issue #914](https://github.com/melian-agent/melian/issues/914) must keep that way open when it has full reviews ask which findings are open.

## What this gives up

- A record that no other names cannot be missed when it is lost.
- One lost record holds up every file of its changeset. On 2026-12-25, `melian/state` held 363 rounds and 340 verifications. The accounts, rounds and verifications there named other records 11,433 times, and the store held every one.
