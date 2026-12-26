# `melian dismiss` answers from the shared records

Amends: [a dismissal names the reports it answers](2026-12-25-a-dismissal-names-the-reports-it-answers.md), what `melian dismiss` writes and replaces, and that it still writes version 2 until its command lands
Amends: [a review on the store's answer decides as a later reader does](2026-12-25-a-review-on-the-stores-answer-decides-as-a-later-reader-does.md), that `melian dismiss` never decides such a review again
Amends: [an unanswered report of planted text stops every review](2026-12-25-an-unanswered-report-of-planted-text-stops-every-review.md), that no command answers a false alarm made before a push

Status: accepted, for [issue #925](https://github.com/melian-agent/melian/issues/925). The coordinator agreed on 26 December 2026 that the store's own answer decides a review made with `--owed-from`, and only when the store holds every record that review counted. That is not a ruling. The rest is the builder's, with what [the first reviews of pull request #935](https://github.com/melian-agent/melian/pull/935#issuecomment-8089423166) changed.

## Problem

A round on GitHub Actions throws its machine away. To answer what it found, the maintainer had to pay for a second review on their own machine, and hope it reported the same finding. A false alarm about planted text was worse: once a push changed its file, no command could answer it.

## Decision

`melian dismiss --records` writes version 3, by the steps [the dismissal decision](2026-12-25-a-dismissal-names-the-reports-it-answers.md#melian-dismiss) sets, with these added.

1. **It replaces what stands.** The record names in `supersedes` each standing dismissal of the finding made at this revision, and holds every report they name. A false alarm also names each one of another kind made at an earlier revision, which it takes back. The same words write nothing only when they are already there at this revision and leave none of those unnamed.
2. **It says whose answer it replaces,** what kind that was and why, since it can be someone else's.
3. **A report of planted text is dismissed by its own ID alone,** never along with a finding on the same lines. A person who clears an ordinary finding has not said the text beside it is harmless.
4. **It names every finding it dismisses, by the store's own merge.** This machine's verdict may have merged fewer.
5. **The store answers when this machine cannot.** That is so with no review here, with a review that lacks the finding, and with one of a later head.
6. **A review made with `--owed-from` is decided again only by the store's answer,** and only when the store holds each run, check and judgement that review counted. Its adjudication input lists them. Otherwise the dismissal is recorded, the command says what to run, and `melian publish` refuses the verdict until then. A dismissal kept to this machine leaves the verdict the same way.
7. **A refuted finding is refused without `--records` too.** A dismissal would hide a later confirmation. With `--records` the store's answer says which findings are refuted, and this machine's verdict does not.
8. **A dismissal is shared only by a record of the revision it was made at.** An older record in the same words may close nothing now, so the review goes on warning that the new one is not shared.

`decideRecords` in the cli package decides every round of the revision from the store alone, with no review on the machine and no model. `melian findings --records` prints what it gives. [Issue #806](https://github.com/melian-agent/melian/issues/806) calls it to set the status when a dismissal lands.

A `git:` store is on GitHub, so the write is public to the repository at once. The agent skills therefore tell an agent to ask the user before it adds `--records git:`. A person at the command line gets no prompt.

## What this gives up

- An adjudication input stored before this lists no records, so a dismissal never decides its review again. The review run again does.
- Two people who dismiss one finding at different revisions in the same words leave two records.
