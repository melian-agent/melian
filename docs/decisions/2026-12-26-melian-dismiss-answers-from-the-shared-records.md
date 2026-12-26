# `melian dismiss` answers from the shared records

Amends: [a dismissal names the reports it answers](2026-12-25-a-dismissal-names-the-reports-it-answers.md), what `melian dismiss` writes and replaces, and that it still writes version 2 until its command lands
Amends: [a review on the store's answer decides as a later reader does](2026-12-25-a-review-on-the-stores-answer-decides-as-a-later-reader-does.md), that a finding only another round's records report cannot be dismissed
Amends: [an unanswered report of planted text stops every review](2026-12-25-an-unanswered-report-of-planted-text-stops-every-review.md), that no command answers a false alarm made before a push

Status: accepted, for [issue #925](https://github.com/melian-agent/melian/issues/925). The coordinator agreed on 26 December 2026 that a dismissal does not decide a review made with `--owed-from` again. That is not a ruling. The rest is the builder's, with what [the reviews of pull request #935](https://github.com/melian-agent/melian/pull/935#issuecomment-8089423166) changed.

## Problem

A round on GitHub Actions throws its machine away. To answer what it found, the maintainer had to pay for a second review on their own machine, and hope it reported the same finding. A false alarm about planted text was worse: once a push changed its file, no command could answer it.

## Decision

`melian dismiss --records` writes version 3, by the steps [the dismissal decision](2026-12-25-a-dismissal-names-the-reports-it-answers.md#melian-dismiss) sets, with these added.

1. **It replaces what stands.** The record names in `supersedes` each standing dismissal of the finding made at this revision, and holds every report they name. A false alarm also names each one of another kind made at an earlier revision, which it takes back. The same words write nothing only when a record at this revision says them already and names all of those.
2. **It says whose answer it replaces,** what kind that was and why, since it can be someone else's.
3. **A report of planted text is dismissed by its own ID alone,** never along with a finding on the same lines. A person who clears an ordinary finding has not said the text beside it is harmless.
4. **It names every finding it dismisses, by the store's own merge.** This machine's verdict may have merged fewer.
5. **The store answers when this machine cannot.** That is so with no review here, with a review that lacks the finding, and with one of a later head.
6. **A review made with `--owed-from` is not decided again,** as [its decision](2026-12-25-a-review-on-the-stores-answer-decides-as-a-later-reader-does.md) says. The command names the one to run next, `melian review <range|"#N"> --owed-from <store>`, which asks no model for what the store covers. `melian publish` refuses the old verdict until then, one that shows a finding only another round reported included. Every reader of the store counts the dismissal at once.
7. **A refuted finding is refused without `--records` too.** A dismissal would hide a later confirmation. With `--records` the store's answer says which findings are refuted, and this machine's verdict does not. A finding whose own report was refuted, while another report merged into it stands, is dismissed by the ID a reader shows, and the record names the report that stands.
8. **A dismissal is shared only by a record of the revision it was made at.** Nor is it by one that another has replaced, or that answers no report the store holds. Each may close nothing now, so the review goes on warning that the new one is not shared.
9. **The finding named is written last.** A `dir:` store writes one record at a time. If it stops half way, the one named is still live in the store, and the same command finds and finishes the rest. This machine's own review then keeps the ones already written live, until each is dismissed by its own ID.

`decideRecords` in the cli package decides every round of the revision from the store alone, with no review on the machine and no model. `melian findings --records` prints what it gives. [Issue #806](https://github.com/melian-agent/melian/issues/806) calls it to set the status when a dismissal lands.

A `git:` store is on GitHub, so the write is public to the repository at once. The agent skills therefore tell an agent to ask the user before it adds `--records git:`. A person at the command line gets no prompt.

## Why no verdict is rebuilt here

An earlier form of this decision rebuilt such a review's verdict from the store's answer. Reviews broke it six times. Another round that had landed since changed the old one's verdict. The base's policy had moved. A second dismissal undid the first. A store held half of a write. Each fix was one more condition on this machine, for work the reader already does. The status on GitHub does not need it: [issue #806](https://github.com/melian-agent/melian/issues/806) decides that from the shared records.

## What this gives up

- After a dismissal, a person runs one more command to decide their own machine's verdict.
- A lens record from before version 4 does not say which files its reports cite, so this command cannot dismiss a report only such a record holds. On 26 December 2026 `melian/state` held 3,356 of them among 6,514 lens records. Three open pull requests have some: [#638](https://github.com/melian-agent/melian/pull/638), [#645](https://github.com/melian-agent/melian/pull/645) and [#677](https://github.com/melian-agent/melian/pull/677). Review the change again, then dismiss.
- Two people who dismiss one finding at different revisions in the same words leave two records.
