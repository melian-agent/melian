# A dismissal names the reports it answers

Amends: [a dismissal record holds what `melian dismiss` stored](2026-11-16-a-dismissal-record-holds-what-melian-dismiss-stored.md), what the record holds
Amends: [a dismissal record is written once](2026-11-18-a-dismissal-record-is-written-once.md), where the record comes from
Amends: [a shared dismissal holds only at its own revision](2026-11-20-a-shared-dismissal-holds-only-at-its-own-revision.md), which a version 3 record does not follow, while an earlier one closes nothing
Amends: [delta review is computed from records](2026-12-11-delta-review-computed-from-records.md), which dismissals a reader applies, and which replaces another
Amends: [a dismissal holds while the code it cites is untouched](2026-12-13-a-dismissal-holds-while-the-code-it-cites-is-untouched.md), where a version 3 record's regions, trigger and mitigating entries come from
Amends: [the coverage reader ends a dismissal by the lines it cites](2026-12-25-the-coverage-reader-ends-a-dismissal-by-the-lines-it-cites.md), the same, and which dismissal replaces another
Amends: [a review on the store's answer decides as a later reader does](2026-12-25-a-review-on-the-stores-answer-decides-as-a-later-reader-does.md), that a finding only another machine reported cannot be dismissed here, that `melian dismiss` never decides such a review again, and that a dismissal filed under another finding is counted: versions 1 and 2 close nothing, and version 3 copies no finding

Status: accepted, for [issue #889](https://github.com/melian-agent/melian/issues/889). The maintainer ruled three times, each in the coordinator's session:

- On 2026-12-21, "889 dismiss by reference", as [the issue](https://github.com/melian-agent/melian/issues/889) records, and "805 dismiss a fallen sighting", by [its decision](2026-12-21-a-dismissal-may-end-a-fallen-sighting.md).
- On 2026-12-26, "889 reread keeps it", [recorded on the issue](https://github.com/melian-agent/melian/issues/889#issuecomment-8072500611): what an edit elsewhere in a cited file does, and that a version 3 dismissal holds across a push for every round.

The coordinator chose four things. Refusing to dismiss a refuted finding, [on issue #486](https://github.com/melian-agent/melian/issues/486#issuecomment-8051558068). One rule for every round. That versions 1 and 2 close nothing. And one test of "the lens has read it again", [shared with issue #895](https://github.com/melian-agent/melian/issues/889#issuecomment-8072854068). The rest is the builder's. Two agents attacked it on real git repositories, one the draft and one the built reader, and this text answers what they found.

## Problem

`melian dismiss` reads the store of the machine it runs on. A round on GitHub Actions throws its store away, so the maintainer's machine holds nothing to dismiss. He must pay for a second review of the same head, and that review may not report the finding.

The round's shared records already hold the finding, its lines and the files it cites. A dismissal copies all of that. A copy also cannot say which report it answered, so no dismissal can reach a report whose code has since changed.

## The record

A dismissal record's payload, version 3. Its key stays the finding's ID.

| Field | What it says |
| --- | --- |
| `by`, `reason`, `at`, `kind` | Who dismissed the finding, why, when, and what kind of dismissal it is |
| `mitigatedBy` | The files that handle the defect elsewhere, for that kind alone, or `null` |
| `revision` | The base and head the dismissal was made at |
| `sightings` | The reports it answers, each `{ round, record, finding }`, sorted, none twice, at least one |

`round` is the round record's ID. `record` is the lens or check record that round names. `finding` is the SHA-256 of the report's canonical JSON as that record holds it, as a verifier's claim names one in `from`.

Nothing is copied from the finding: no text, line, severity, trigger or file entry. `mitigatedBy` is the person's own statement, and its entries come from git.

## Which reports a dismissal answers

A reader looks up each named report alone. One it cannot find answers nothing, and the others still count. A report is found when all of these hold:

1. The round is in the store, for this changeset, with every record it names.
2. The round names the record, the record holds a report with that hash, and a lens or check record's own revision is the round's.
3. The report's finding ID is the dismissal's key.
4. The coverage reader counts the report, or the round's account does. A static or guardrail report is counted by the account alone. One exception: an injection attempt the round met, which stays unanswered even when a deeper run settled it.

The look-up reads every record the reader was given, the branch's tip included, even when it decides a round at an older basis. A record never changes, so a report found once is found again. A round that lands after the dismissal that names it is found from then on, which can only close more of what a person dismissed. Without this, a round that ran beside another could not be cleared by a dismissal of the other's report.

A dismissal none of whose reports is found applies to nothing. `melian coverage` and `melian findings` print each such dismissal and why. An answer that a dismissal decided lists in `relied` the dismissal and, for each report it names that was found, its record, its round and that round's account. A static check's report is not in the answer, so a dismissal of one is not listed, as today.

## What each answered report closes

First the reader asks whether the report stood when it was dismissed. It stood when every file it cites had, at `revision`, the entries the report's own lens record states. Git gives the entries at `revision` alone. So a force push that loses the head a report was made at leaves the report dismissible. A static or guardrail report states no entries, so it stood only when `revision` is its round's.

If git cannot read `revision`, the report closes nothing. In every case below, each file in `mitigatedBy` must have been a regular file at `revision`'s head, and have the same entries now. A symlink or a submodule is not one, since its entry says nothing of the code it points to. A path git cannot read is not one either, and it stops no other dismissal from being read.

### It stood when it was dismissed

The person read those lines, so the dismissal answers the lines, by the rule the host and the reader follow today. It closes any standing report of the finding, whichever lens or round made it, while all of these hold:

- every line the answered report cites is untouched since `revision`;
- every line the other report cites lies inside those lines, and is untouched too;
- the other report's trigger meets the answered report's own.

It answers an injection attempt by the same rule, whether or not the attempt still stands, when it calls it a false alarm.

Each answered report is tested alone. Two are never joined, so a report that spans the lines of both is closed by neither.

### It has fallen since

A report falls when any file it cites changes, even on lines it does not cite. Its lens then owes the finding's file. The dismissal goes on closing that same report, by record and hash, once both of these hold:

- every line the report cites is untouched since `revision`;
- the same lens finished a read of the finding's file, whole, at a head where every file the report cites was as it is now, and no run of that lens on that same code reported the finding, or restated that report under another ID.

So running the lens again until it says nothing clears nothing: what it reported once on this code, a person answers. A run that did not finish, or whose level was too low to cover the file, counts here too, since it did report the finding. The coordinator first asked for finished runs, and agreed on 2026-12-26 that counting every run is safer. It agreed one more reading. The deeper run decides for the quick run that moved on to it, so a quick run whose report the deeper one settled made none. Otherwise a person would be asked again after every edit. Neither is a ruling.

`CountedRecords.silentOn` is the second test, and the only place it is written. Coverage alone would not do. A finding in `a.ts` cites `lib/x.ts`, and only `lib/x.ts` is edited. The lens's old read of `a.ts` still covers it, though it never saw the edit.

Until such a read, the file stays owed. So a person is not asked again about code they read, and the lens has read every change around it. This narrows "847 remove payoff": a lens's silence ends the debt only of a report a person already dismissed.

A lens that reports the finding again was not silent, so the old report stays owed unless the new one replaces it. A report as severe or worse, on the lines the person read, does, and the dismissal closes both. A milder one, or one on other lines that is then refuted, does not, so a person dismisses the old report again.

A lens that has left the policy reads nothing again, so its report waits for a person too.

Example: someone dismisses a false alarm on line 10 of `a.ts`, which cites `lib/x.ts`. A push deletes a guard in `lib/x.ts` that the report never cited. The dismissal alone must not clear `a.ts`: only the lens, reading `a.ts` again beside the new `lib/x.ts`, can say whether the finding is now real.

### It had fallen already

The dismissal then closes that one report, by record and hash, and no other. It does so while every file the report rests on is exactly as the person saw it at `revision`. Those are the files it cites, the file its debt fell on then, and each file its debt falls on now. Where git cannot say which file that was, every changed file counts. A symlink or a submodule is known unchanged only at `revision` itself.

The file at `revision` matters because git finds a rename by likeness. A person dismisses a report whose file became `c.ts`. A push then rewrites most of `c.ts`, and git now says the old file was deleted, which it already was. Without this rule the dismissal would still hold. The file now matters because a push can bring the code back in a file that person never saw.

It ends the debt that report leaves: the file it keeps owed, or a report whose lens has left the policy. When the report is an injection attempt and the dismissal calls it a false alarm, it also answers the attempt. Otherwise an attempt that fell because another file changed would keep every run from counting for good.

If the file is restored, the report stands, and this dismissal no longer applies. If the file then returns to what it was at `revision`, the dismissal applies again, since the reader derives its answer.

A finding with one report dismissed while standing and another dismissed after it fell reads dismissed. If any other report of it is live, that one speaks.

## A round whose account names no basis

The same rule decides it. A full round names no basis, and each report it counts stands at its own revision, so the reader asks of each one alone what the coverage answer asks: does a dismissal close it? The finding reads dismissed when the answer is yes for every report the round counts. A report the round's own verifier refuted needs no closing, unless a trust floor protects it, since a person may still have to read it.

So another round never decides whether this one's report is dismissed. A report another round makes on other lines is live in that round, and the pull request still waits for it.

So a version 3 dismissal holds across a push, in every round, while its lines are untouched. [The ruling of 2026-11-20](2026-11-20-a-shared-dismissal-holds-only-at-its-own-revision.md) ended a shared dismissal at the next push, because the reader of that day held no clone and could not see what moved. This reader has one, and the maintainer lifted that ruling for version 3.

A clone that lacks a commit the rule needs closes nothing. A reader with no clone, such as `RecordedRound.contents`, applies no version 3 dismissal.

An earlier version had a second rule here, by revision, trigger and the rounds the writer held. Both attacks found holes in it: a dismissal nobody could repeat to effect, one a later round ended for good, and one that hid a report from a person. The one rule has none of them.

## Which dismissal replaces another

A dismissal replaces another only when it names it in `supersedes`, both are version 3 of one finding at one `revision`, and its `sightings` hold every one the other names. So nothing the older one closed is left open by accident. A replacement can still end sooner, when its `mitigatedBy` file changes. That is what the person said when they changed the reason.

One case reaches past a push. While a dismissal of any other kind stands, a report of planted text is not answered, by "791 simple rule". A person who chose the wrong kind and corrects it after a push would then be stuck, since their first dismissal was made at another revision. So a false alarm takes back each dismissal it names in `supersedes`, wherever that was made. This changes only whether planted text is answered. `melian coverage` says whose dismissal was taken back, and by whom, since it can be someone else's.

## `melian dismiss`

`melian dismiss <range|"#N"> <finding> --kind … --reason … --records <store>` reads the store and writes one record for each finding it dismisses. It needs no local review.

1. `--records` takes `dir:<path>`, as today, or `git:<remote>` for a pull request. A `git:` remote must be the pull request's own repository, over https or ssh, as `melian findings --records` requires. The command fetches the pull request first, so `revision` is its head now.
2. It refuses unless the base's `melian.yaml` writes `trust.writers: true`.
3. It computes the coverage answer at `revision` and names every report of the finding that the answer shows live, open or dismissed: each that stands, each fallen one still open, each unanswered injection attempt, and each refuted report a trust floor protects. Where several rounds name one record, it names one that counts the report. It adds the reports of this revision's static checks and guardrails.
4. The findings merged into the one named, by one snippet, are dismissed with it, each in a record of its own, as today. The command works the merge out from the store's answer, since there may be no local review to read it from. `--only` dismisses the one alone.
5. It refuses a finding the store does not report, one the store's answer lists as refuted, and a path in `mitigatedBy` that is no regular file at the head. A refuted report a trust floor keeps for a person to read is not refuted in that sense, and can be dismissed.
6. It writes nothing when a dismissal that no other replaces says the same, field for field but the time.
7. The record names in `supersedes` each standing dismissal of the finding made at this `revision`, and holds every report they name, so it replaces them. A false alarm also names each one of another kind made at an earlier revision, which it takes back. Point 6 does not apply while such a dismissal stands unnamed: the same words then write a new record.
8. A report of planted text is dismissed by its own ID alone, never along with a finding on the same lines. A person who clears an ordinary finding has not said the text beside it is harmless.

If this machine holds a review of the head whose verdict has the finding, the command also records the dismissal there and decides that verdict again, from the store's answer read again with the new record. Both happen or neither does, as today. That verdict may hold a finding only another round reported, which is now dismissed like any other. With no such review, the command says that the next round on this store reads the dismissal.

A review made with `--owed-from` took its verdict from the store, so only the store's answer decides it again: the host works nothing out. Where the store lacks a record that review counted, the answer cannot speak for it. The command then records the dismissal, says the verdict was not decided, and `melian publish` refuses that verdict until the review runs again. A dismissal kept to this machine leaves it the same way.

`decideRecords` in the cli package then decides every round of the revision from the store alone, with no review on the machine and no model. `melian findings --records` prints what it gives. [Issue #806](https://github.com/melian-agent/melian/issues/806) calls it to set the status when a dismissal lands.

Without `--records` nothing else changes: the dismissal stays on this machine.

## Versions 1 and 2

A shared dismissal of version 1 or 2 is read without failing, and closes nothing. `melian coverage` and `melian findings` say how many there are, and that each must be made again. No such record is on `melian/state`: its relay always refused them, and on 2026-12-25 it held none among 8,916 files. Only a private `dir:` store could hold one. No stored record is rewritten, since a record is written once. A dismissal on the host that made it, with no store, is untouched.

This took out the rules for a copied dismissal: its frontier, the rounds since it, what a push ended, and which copy replaced another by the entries it cites.

A build that knows only version 2 refuses a changeset that holds a version 3 record, as every strict payload does. It fails closed.

## Keys

- **Dismissal record key.** Unchanged: the finding's ID. A record whose named report has another ID answers nothing.
- **A named report**, `{ round, record, finding }`, is a new key. A match decides that a dismissal answers that report. Left out: nothing of the report, since the hash covers its whole text.

## What this gives up

- **Dismissing a finding this machine alone holds, with `--records`, is refused.** Its round must be in the store first, and the refusal says which command puts it there: `melian review --records`, or `melian records relay`. Today the dismissal's copy stands without it. The coordinator chose this [in the same answer](https://github.com/melian-agent/melian/issues/889#issuecomment-8070585277).
- **A dismissal needs its round for as long as it is read.** Records leave a store only with their whole changeset, so none is orphaned by Melian itself.
- **A force push can end one early.** If git no longer holds `revision`, the dismissal closes nothing. Dismissing again at the present head works.
- **A lens that reports the finding again more mildly, or on other lines where it is refuted, leaves the old report owed.** It was not silent, so a person dismisses the old report again. The coordinator accepted this.
- **Planted text in a record no round names cannot be named.** A dismissal of another report on the same lines answers it. Until then no run of the changeset counts, by "791 simple rule".
- **A lens can miss what an edit broke.** Someone dismisses a finding, a push changes a line it does not cite and makes it real, and the lens reads the file again and says nothing. The finding stays dismissed. A full review on the host does the same, by [the dismissal decision](2026-12-13-a-dismissal-holds-while-the-code-it-cites-is-untouched.md).
- **A report on the same lines that nobody named is owed once it falls.** Another lens's report made after the dismissal is closed while it stands. After an edit it needs a dismissal of its own.
- **A dismissal written while an owed-only round runs makes that round's relay refuse.** The round is run again. [The owed-only decision](2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md) already names this.
- **A full review with no `--owed-from` does not read the store's dismissals**, as today.

## Tests

The attack left 81 cases on real git repositories. Each becomes a test of the real code as it is built. `dismissal-after-an-edit.test.ts` holds those that compared the rules the maintainer chose between. Those that broke version 1 of the draft, or the rule without the lens's second read, keep their names:

- **It cleared too much:** a renamed file edited after its fallen report was dismissed; a round whose record never landed; a symlink whose target changed; the code copied to a new file after its fallen report was dismissed; a guard deleted in a cited file that no lens read beside the finding's own.
- **Nobody could dismiss it:** a report whose head a force push lost; an injection attempt that fell because another file changed; a finding one lens confirmed and another's verifier refuted.
- **Order:** the same records in two arrival orders give one answer, and so does the answer derived again.
