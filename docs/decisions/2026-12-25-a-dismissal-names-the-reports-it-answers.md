# A dismissal names the reports it answers

Amends: [a dismissal record holds what `melian dismiss` stored](2026-11-16-a-dismissal-record-holds-what-melian-dismiss-stored.md), what the record holds
Amends: [a dismissal record is written once](2026-11-18-a-dismissal-record-is-written-once.md), where the record comes from
Amends: [a shared dismissal holds only at its own revision](2026-11-20-a-shared-dismissal-holds-only-at-its-own-revision.md), what a reader of a round with no basis tests a version 3 record against
Amends: [a dismissal holds while the code it cites is untouched](2026-12-13-a-dismissal-holds-while-the-code-it-cites-is-untouched.md), where a version 3 record's regions, trigger and mitigating entries come from
Amends: [the coverage reader ends a dismissal by the lines it cites](2026-12-25-the-coverage-reader-ends-a-dismissal-by-the-lines-it-cites.md), the same, and which dismissal replaces another
Amends: [a review on the store's answer decides as a later reader does](2026-12-25-a-review-on-the-stores-answer-decides-as-a-later-reader-does.md), that a finding only another machine reported cannot be dismissed here

Status: draft, version 3, for [issue #889](https://github.com/melian-agent/melian/issues/889). It was written and attacked before any code. The maintainer ruled on 2026-12-21, in the coordinator's session, "889 dismiss by reference", as [the issue](https://github.com/melian-agent/melian/issues/889) records. He also ruled "805 dismiss a fallen sighting" that day, by [its decision](2026-12-21-a-dismissal-may-end-a-fallen-sighting.md). Refusing to dismiss a refuted finding is the coordinator's decision, [on issue #486](https://github.com/melian-agent/melian/issues/486#issuecomment-8051558068). The rest is the builder's. A fresh agent attacked version 1 on real git repositories before any code was written, and this version answers what it found. A second agent then attacked the built reader, and version 3 answers what that found. One rule waits for the maintainer: when a dismissal outlives an edit elsewhere in a cited file, under "It has fallen since".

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
| `frontier` | Every round of the changeset the store held as it was made, in ID order |

`round` is the round record's ID. `record` is the lens or check record that round names. `finding` is the SHA-256 of the report's canonical JSON as that record holds it, as a verifier's claim names one in `from`.

Nothing is copied from the finding: no text, line, severity, trigger or file entry. `mitigatedBy` is the person's own statement, and its entries come from git. `frontier` is a fact only the writer knows.

## Which reports a dismissal answers

A reader looks up each named report alone. One it cannot find answers nothing, and the others still count. A report is found when all of these hold:

1. The round is in the store, for this changeset, with every record it names.
2. The round names the record, the record holds a report with that hash, and a lens or check record's own revision is the round's.
3. The report's finding ID is the dismissal's key.
4. The coverage reader counts the report, or the round's account does. A static or guardrail report is counted by the account alone. One exception: an injection attempt the round met, which voids a read even when a deeper run settled it.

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

It lifts the void of an injection attempt by the same rule, whether or not the attempt still stands, as today.

Each answered report is tested alone. Two are never joined, so a report that spans the lines of both is closed by neither.

### It has fallen since

A report falls when any file it cites changes, even on lines it does not cite. Its lens then owes the finding's file until it reports the finding again. **This waits for the maintainer.** The builder recommends that the dismissal goes on closing that same report, by record and hash, while all of these hold:

- every line the report cites is untouched since `revision`;
- a finished run of the same lens covers the finding's file now, and at that run's head every file the report cites was as it is now;
- the lens is still in the policy for the file.

Until such a run, the file stays owed. So a person is not asked again about code they read, and the lens has read every change around it.

Example: someone dismisses a false alarm on line 10 of `a.ts`, which cites `lib/x.ts`. A push deletes a guard in `lib/x.ts` that the report never cited. The dismissal alone must not clear `a.ts`: only the lens, reading `a.ts` again beside the new `lib/x.ts`, can say whether the finding is now real.

### It had fallen already

The dismissal then closes that one report, by record and hash, and no other. It does so while all of these hold:

- the report does not stand now;
- every file it cites has the entries it had at `revision`;
- so does the file its debt fell on at `revision`, and every file it falls on now. Where a file was renamed that is the file it became, and where git cannot follow it now, every changed file;
- all of those are regular files.

At `revision` itself nothing has moved, so the first of these is enough. Anywhere else, a dismissal whose debt git could not place at `revision` closes nothing, since nothing says which file the person looked at.

The file at `revision` matters because git finds a rename by likeness. A person dismisses a report whose file became `c.ts`. A push then rewrites most of `c.ts`, and git now says the old file was deleted, which it already was. Without this rule the dismissal would still hold.

It ends the debt that report leaves: the file it keeps owed, or a report whose lens has left the policy. When the report is an injection attempt, it also lifts the attempt's void. Otherwise an attempt that fell because another file changed would void every read of its own file for good.

If the file is restored, the report stands, and this dismissal no longer applies. If the file then returns to what it was at `revision`, the dismissal applies again, since the reader derives its answer.

A finding with one report dismissed while standing and another dismissed after it fell reads dismissed. If any other report of it is live, that one speaks.

## A round whose account names no basis

A dismissal still holds there only at one revision, by [the decision of 2026-11-20](2026-11-20-a-shared-dismissal-holds-only-at-its-own-revision.md), and the reader needs no git. "The rounds since" are the round read and every round outside the dismissal's `frontier`. A version 3 dismissal holds when all of these do:

- its `revision` is the round's, and every round since reviewed that revision;
- no round since names a record the set lacks, or follows a round neither the set nor the `frontier` holds;
- every report of the finding those rounds count lies inside the lines of a named report made at that revision, and meets its trigger. A report the round's own verifier refuted, and confirmed nowhere, is left out, since the command does not name it. One a trust floor protects is not left out, since a person may still have to read it.

A named report made at another revision closes nothing in such a round.

A round since may name a basis. It then also counts reports its own records do not hold, and each of those must meet the same test. A report that has fallen is left out, since its lines are an older head's.

Only counted reports are tested, where a version 2 record tests every one. A quick run's report that a deeper run settled decides nothing in the verdict, and no dismissal can name it, so testing it would leave a finding nobody could dismiss. The host does test it, so the reader is looser than the host here. An injection attempt is still tested, whether a deeper run settled it or not. The coordinator chose this [on the issue](https://github.com/melian-agent/melian/issues/889#issuecomment-8070585277) on 2026-12-25; it is not a ruling.

## Which dismissal replaces another

A version 3 dismissal replaces another only when it names it in `supersedes`, both are version 3 of one finding at one `revision`, and its `sightings` hold every one the other names. So nothing the older one closed is left open by accident. A replacement can still end sooner, when its `mitigatedBy` file changes. That is what the person said when they changed the reason.

Two dismissals with the same words are still two when their `frontier` differs, so repeating one after a new round writes a new record, which replaces the old.

Version 2 and version 3 never replace each other, whatever a record says. Both stand, each closes what it closes, and the later one's reason is shown.

## `melian dismiss`

`melian dismiss <range|"#N"> <finding> --kind … --reason … --records <store>` reads the store and writes one record for each finding it dismisses. It needs no local review.

1. `--records` takes `dir:<path>`, as today, or `git:<remote>` for a pull request. A `git:` remote must be the pull request's own repository, over https or ssh, as `melian findings --records` requires. The command fetches the pull request first, so `revision` is its head now.
2. It refuses unless the base's `melian.yaml` writes `trust.writers: true`.
3. It computes the coverage answer at `revision` and names every report of the finding that the answer shows live, open or dismissed: each that stands, each fallen one still open, each injection attempt that voids a read, and each refuted report a trust floor protects. Where several rounds name one record, it names one that counts the report. It adds the reports of this revision's static checks and guardrails.
4. The findings merged into the one named, by one snippet, are dismissed with it, each in a record of its own, as today. The command works the merge out from the store's answer, since there may be no local review to read it from. `--only` dismisses the one alone.
5. It refuses a finding the store does not report, one the store's answer lists as refuted, and a path in `mitigatedBy` that is no regular file at the head. A refuted report a trust floor keeps for a person to read is not refuted in that sense, and can be dismissed.
6. It writes nothing when a dismissal that no other replaces says the same, field for field but the time, `frontier` included.

If this machine holds a review of the head whose verdict has the finding, the command also records the dismissal there and decides that verdict again, from the store's answer read again with the new record. Both happen or neither does, as today. That verdict may hold a finding only another round reported, which is now dismissed like any other. With no such review, the command says that the next round on this store reads the dismissal.

Without `--records` nothing changes: the dismissal stays on this machine.

## What happens to version 2

Version 3 replaces it for writing. Version 1 and version 2 records stay readable, under the rules they have. No stored record is rewritten, since a record is written once, so there is nothing to migrate. A test reads a store that main's code wrote.

A build that knows only version 2 refuses a changeset that holds a version 3 record, as every strict payload does. It fails closed.

## Keys

- **Dismissal record key.** Unchanged: the finding's ID. A record whose named report has another ID answers nothing.
- **A named report**, `{ round, record, finding }`, is a new key. A match decides that a dismissal answers that report. Left out: nothing of the report, since the hash covers its whole text.

## What this gives up

- **Dismissing a finding this machine alone holds, with `--records`, is refused.** Its round must be in the store first, and the refusal says which command puts it there: `melian review --records`, or `melian records relay`. Today the dismissal's copy stands without it. The coordinator chose this [in the same answer](https://github.com/melian-agent/melian/issues/889#issuecomment-8070585277).
- **A dismissal needs its round for as long as it is read.** Records leave a store only with their whole changeset, so none is orphaned by Melian itself.
- **A force push can end one early.** If git no longer holds `revision`, the dismissal closes nothing, as a version 2 one does today. Dismissing again at the present head works.
- **A lens can miss what an edit broke.** Someone dismisses a finding, a push changes a line it does not cite and makes it real, and the lens reads the file again and says nothing. The finding stays dismissed. A full review on the host does the same, by [the dismissal decision](2026-12-13-a-dismissal-holds-while-the-code-it-cites-is-untouched.md).
- **A report on the same lines that nobody named is owed once it falls.** Another lens's report made after the dismissal is closed while it stands. After an edit it needs its lens again, or a dismissal of its own.
- **A hand-built record can name a mitigating file that does not exist.** A round with no basis is read without git, so its reader cannot tell. `melian dismiss` refuses to write one.
- **A dismissal written while an owed-only round runs makes that round's relay refuse.** The round is run again. [The owed-only decision](2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md) already names this.
- **A full review with no `--owed-from` does not read the store's dismissals**, as today.

## Tests

The attack left 81 cases on real git repositories. Each becomes a test of the real code as it is built. Those that broke version 1, or the rule without the lens's second read, keep their names:

- **It cleared too much:** a renamed file edited after its fallen report was dismissed; a round whose record never landed; a symlink whose target changed; a guard deleted in a cited file that no lens read beside the finding's own.
- **Nobody could dismiss it:** a report whose head a force push lost; an injection attempt that fell because another file changed; a dismissal repeated after a late round; a finding one lens confirmed and another's verifier refuted.
- **Order:** the same records in two arrival orders give one answer, and so does the answer derived again.
