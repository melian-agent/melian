# Planted text holds a review on one machine too

Amends: [Melian's local store prunes only the cache it can rebuild](2026-11-14-store-retention.md), one more part that is kept, `records/`
Amends: [Planted text that is gone is closed at a commit](2026-12-25-planted-text-that-is-gone-is-closed-at-a-commit.md), that `--kind removed` needs `--records`, that each touched file has a limit of its own, and that a report only an unfinished round holds cannot be closed
Amends: [`melian dismiss` answers from the shared records](2026-12-26-melian-dismiss-answers-from-the-shared-records.md), what the command does with no `--records`
Amends: [a dismissal names the reports it answers](2026-12-25-a-dismissal-names-the-reports-it-answers.md), that planted text in a record no round names cannot be named
Amends: [what one finding may hold](2026-12-25-what-one-finding-may-hold.md), which of the 64 findings a lens may report are kept for planted text
Amends: [a lens is told once what it has not read](2026-12-26-a-lens-is-told-once-what-it-has-not-read.md), why a lens at its findings budget is told nothing

Status: active, for [issue #915](https://github.com/melian-agent/melian/issues/915). It serves promise 16 of [what Melian promises](../promises.md). The coordinator chose the first of [the plan's](https://github.com/melian-agent/melian/issues/915#issuecomment-8096038750) two ways [on the issue](https://github.com/melian-agent/melian/issues/915#issuecomment-8096044208). It is not a ruling. The maintainer asked for [the two bounds and tests](https://github.com/melian-agent/melian/issues/915#issuecomment-8135380024) on 28 December 2026. He ruled twice more on 1 January 2027, his time, in the coordinator's session, [recorded on pull request #988](https://github.com/melian-agent/melian/pull/988#issuecomment-8273454870):

- **"Hold and answer"**: a report from a review that was killed holds the change until a person answers it, and a person can. That is point 3 below.
- **"988 leave it"**: where a copy of shared records is cut off before a report's own record lands, a plain review on that machine can still pass. "What it gives up" says so.

## Problem

A review that planted text could have steered does not count until a person has looked. That held for shared reviews alone. On one machine, each of these passed:

- A person says the text is real and leaves it there.
- The same version is reviewed again, and the lens misses the text.
- A push changes another file, and the next review misses it.

A repository that shares no reviews sets its status from such a review.

## Choice

**Every review and every `melian dismiss` writes its records on its own machine, and the coverage reader decides from them whether planted text waits.** Two earlier drafts gave the machine a rule of its own, and a reader broke both. Each gap was in the second copy of a rule.

1. **The store.** `records/` in Melian's folder in the clone, a `DirectoryRecordStore` in the form a review shares. Test runs write `scripted/records/`. It is written whatever the base says of a store's writers, since only this machine writes it.
2. **What was read is copied too.** A record names others. A review that acts on a named store, or writes to one, copies every record of the changeset it read there. A record this machine makes is written here first and to the named store second, so a shared store that fails loses nothing here.
3. **A person can answer every report, whether or not its review finished.** A review writes each lens's record as the lens ends, and last the round that names them all. A dismissal names a report through its round, so nobody could answer a report of a review that was killed. Such a report goes on waiting, as [the decision on the wait](2026-12-25-an-unanswered-report-of-planted-text-stops-every-review.md) says. A dismissal now names it by its record, whose ID it gives in the round's place. [How it was attacked](#a-report-with-no-round) is below. It holds in a shared store too.
4. **A record that never landed is made again.** A review stores each raw report as its lens makes it, and writes the record later, which can fail. Where no record holds a report of planted text, Melian makes one from the raw report. [The next section but one](#a-report-whose-record-never-landed) says how.
5. **The wait is derived.** `CoverageReader.waiting` gives the reports no person has answered. A review, `melian findings`, `melian dismiss` and `melian publish` ask it each time, and show the verdict as not reviewed while there is one. The stored verdict never says so, so an answer brings it back at once. `melian findings --records` asks it of the store it was given.
6. **`melian dismiss` with no `--records` answers in this store,** by the rules a shared store has. So planted text is dismissed by its own ID alone, and `--kind removed` works. A finding the store does not report, such as a static check's, is dismissed in the machine's storage as before. An ordinary finding the newest review lacks is refused as before too, since no later plain review would read the answer.
7. **`melian publish` posts nothing while one waits.** It sets `melian/review` to `error`, unless the repository shares its reviews. There [the shared reviews decide the status](2026-12-28-publishing-needs-a-shared-review.md), and wait by the same rule for a report they hold. It asks again once it has posted, since another review can finish meanwhile, and then sets the status and says so.
8. **A lens past its findings budget may still report planted text.** Otherwise ordinary findings a change invites could fill the budget and hide it. A record holds 64 findings at most, so no lens reports more of any kind. A lens may report 63 ordinary ones, and the last place is kept for planted text. One report is enough to wait on. A lens at its budget is still not told which files it has not read, since it could report no defect it found there.
9. **The look for text a person called removed reads at most 64 MiB,** the touched files on both sides together, and at most 16 MiB of one file. Each file had a limit and their number had none. Looking takes some sixty times the memory of the file, so one of 63 MiB ran a small machine out of it. Past either, or where git lacks a file, the command refuses.

## A report with no round

Two forms were tried first, and a review broke each. Reports with no round waited with no answer, so a person who stopped a review, removed the text and pushed was stuck. Then this machine ignored them. A review was stopped, a push changed another file, and the next review passed with the text still there.

The name holds only for planted text, in a lens's record that says which commit it read. The report's own rule must be planted text, with no claim of another rule merged in, so no ordinary finding is answered this way. [The attacks](https://github.com/melian-agent/melian/pull/988#issuecomment-8272669632) were made on paper before it was built, and `dismissal-names-reports.test.ts` tries them.

- A record that names the wrong commit can only add a wait. Git still says whether the files it cites were the same where the person answered.
- One command names a killed review's report and a finished one's, and answers both.
- A review can still be running when a person answers its early record. Its final record is the same run's, so the same report there stays answered.
- When the record goes, its answer finds nothing, and any other report of the text waits.
- An older Melian looks for a round of that ID, finds none, and goes on waiting.

## A report whose record never landed

This machine's stored verdict stood in for such a report at first. A verdict merges reports and trims them, so it had to be compared with the records by ID, then by version, then by lines. Four rounds running found a case each comparison missed. The comparison went away, and the records are the one source. [The attacks](https://github.com/melian-agent/melian/pull/988#issuecomment-8277061469) were answered on paper first, and the coordinator agreed the rule.

- **The match is exact:** the report's own hash, at the version it was made at.
- **The record adds a wait and nothing else.** It says that its run gave no answer and was shown nothing, so it covers nothing.
- **The same report makes the same record,** whoever makes it and however often.
- `melian findings` and `melian publish` make it in memory. `melian review` writes it before it starts, since reviewing one version again clears its raw reports. `melian dismiss` writes it before it answers. Where the write fails, both stop.
- **A named store is copied here first,** so a report whose record it holds gets no second one, which would want an answer of its own. Where the store cannot be read, the command stops, and still saves the report.
- **A false alarm counts from the records alone.** One given under an older Melian has none, so it is asked for once more.

Example: a full disk loses every record of a review that reported `a.ts` line 5. The author pushes a change to `b.ts`, and the next review misses the text. It reads not reviewed, and names `a.ts` line 5, as it would had the record landed.

## What it gives up

- A wrong report of planted text stops a local review until someone answers it.
- An older Melian wrote no such records. A false alarm dismissed under one does not answer a report made since, so the person is asked once more. Its form also took planted text along with an ordinary finding on the same line, and nothing stored tells the two apart.
- A range and a pull request number are different reviews to Melian, as they are for dismissals. A report under `main...feature` is unknown under `#7`.
- A colleague's record copied here still counts here if the base later stops trusting its writers. It trusted them when the review read them.
- Where a repository shares its reviews, an answer a colleague gave in the shared store is unknown here until a review or a dismissal on this machine reads that store. Until then `melian publish` here refuses, and prints the command that answers.
- A person can delete Melian's folder in the clone, which holds the raw reports and the records. The next review then knows nothing of an earlier report. A new clone is the same.
- A shared store can lose a record for good. A review here does not wait for it, as [the decision on missing records](2026-12-25-a-missing-record-stops-every-review.md) keeps a full review as the way out. A copy cut off half way is the same. A report waits here once its own record has landed. Until then this machine knows what it knew before. The command fails, and the next one copies the rest.
- A store that cannot be read can hold a report's record already. The one saved here is then a second, and a person who said in that store that the text is gone is asked once more.
- A raw report can be past making a record of, where git no longer holds its commit, or an older Melian made it in a form no record takes. Nothing waits for it then. Each command that would have waited says so, with the finding and the version.
- A review can be killed, and started again at the same version with another model for a lens. Until the old lens is replaced it still runs. A report of planted text it stores in those seconds is cleared with the rest of its work.
- A publication an older Melian left cut off can hold planted text that no raw report holds any more. It is posted as that Melian would have posted it. This one plans no publication while such text waits.
- A dismissal can be cut off between this machine's store and the named one. Run again, it leaves two here. If the person then changes their mind, the first still says the text is real, so this machine waits until a dismissal with no `--records` takes it back.
- `melian findings --round` shows what one round decided then, and no wait.
- Every review waits for its walkthrough before it writes its round, as one with `--records` did. The command waited for it before it ended anyway.
- The store grows, about 1 MB for a pull request, and nothing removes it. [The retention decision](2026-11-14-store-retention.md) keeps it as it keeps changeset files.

[Issue #914](https://github.com/melian-agent/melian/issues/914) builds on this store: there a plain review acts on all of it.
