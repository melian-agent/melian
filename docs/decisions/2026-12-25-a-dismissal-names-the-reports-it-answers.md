# A dismissal names the reports it answers

Amends: [a dismissal record holds what `melian dismiss` stored](2026-11-16-a-dismissal-record-holds-what-melian-dismiss-stored.md), what the record holds
Amends: [a dismissal record is written once](2026-11-18-a-dismissal-record-is-written-once.md), where the record comes from
Amends: [a shared dismissal holds only at its own revision](2026-11-20-a-shared-dismissal-holds-only-at-its-own-revision.md), what a reader of a round with no basis tests a version 3 record against
Amends: [a dismissal holds while the code it cites is untouched](2026-12-13-a-dismissal-holds-while-the-code-it-cites-is-untouched.md), where a version 3 record's regions, trigger and mitigating entries come from
Amends: [the coverage reader ends a dismissal by the lines it cites](2026-12-25-the-coverage-reader-ends-a-dismissal-by-the-lines-it-cites.md), the same, and which dismissal replaces another
Amends: [a review on the store's answer decides as a later reader does](2026-12-25-a-review-on-the-stores-answer-decides-as-a-later-reader-does.md), that a finding only another machine reported cannot be dismissed here

Status: draft, for [issue #889](https://github.com/melian-agent/melian/issues/889), written before any code. The maintainer ruled on 2026-12-21, in the coordinator's session, "889 dismiss by reference", as [the issue](https://github.com/melian-agent/melian/issues/889) records. He also ruled "805 dismiss a fallen sighting" that day, by [its decision](2026-12-21-a-dismissal-may-end-a-fallen-sighting.md). Refusing to dismiss a refuted finding is the coordinator's decision, [on issue #486](https://github.com/melian-agent/melian/issues/486#issuecomment-8051558068). The rest is the builder's.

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
2. The round names the record, and the record holds a report with that hash.
3. The report's finding ID is the dismissal's key.
4. The round counts the report, as its verdict did. One exception: an injection attempt the round met, which voids a read even when a deeper run settled it.

The look-up reads every record the reader was given, the branch's tip included, even when it decides a round at an older basis. A record never changes, so a later look-up finds the same report. Without this, a round that ran beside another could not be cleared by a dismissal of the other's report.

A dismissal none of whose reports is found applies to nothing. `melian coverage` and `melian findings` print each such dismissal and why.

## What each answered report closes

First the reader asks git whether the report stood when it was dismissed. It stood when every file it cites had the same entries, at base and head, at `revision` as at its round's revision. If git cannot read either revision, the report closes nothing.

**It stood.** The person read those lines, so the dismissal answers the lines, by the rule the host and the reader follow today. It closes any standing report of the finding, whichever lens or round made it, while all of these hold:

- every line the answered report cites is untouched since `revision`;
- every line the other report cites lies inside those lines, and is untouched too;
- the other report's trigger meets the answered report's own;
- every file in `mitigatedBy` was a file at `revision`'s head, and has the same entries now.

Each answered report is tested alone. Two are never joined, so a report that spans the lines of both is closed by neither.

**It had fallen.** A file it cites had changed. The dismissal then closes that one report, by record and hash, and no other. It does so while all of these hold:

- the report does not stand now;
- every file it cites has the entries it had at `revision`;
- the `mitigatedBy` files are unchanged, as above.

It ends the debt that report leaves: the file it keeps owed, or a report whose lens has left the policy. It lifts no injection attempt's void. Reading the files again does that once the attempt's text has gone.

If the file is restored, the report stands, and this dismissal no longer applies. If the file then returns to what it was at `revision`, the dismissal applies again, since the reader derives its answer.

A finding with one report dismissed while standing and another dismissed after it fell reads dismissed. If any other report of it is live, that one speaks.

## A round whose account names no basis

A dismissal still holds there only at one revision, by [the decision of 2026-11-20](2026-11-20-a-shared-dismissal-holds-only-at-its-own-revision.md), and the reader needs no git. A version 3 dismissal holds when all of these do:

- its `revision` is the round's, and no round outside its `frontier` reviewed another;
- every report the round counts, and every one a round outside the `frontier` counts, lies inside the lines of a named report made at that revision, and meets its trigger;
- every report of the finding in those rounds, counted or not, meets the trigger of a named report made there.

A named report made at another revision closes nothing in such a round.

## Which dismissal replaces another

A version 3 dismissal replaces another only when it names it in `supersedes`, both are version 3 of one finding at one `revision`, and its `sightings` hold every one the other names. So nothing the older one closed is left open by accident. A replacement can still end sooner, when its `mitigatedBy` file changes. That is what the person said when they changed the reason.

Version 2 and version 3 never replace each other. Both stand, each closes what it closes, and the later one's reason is shown.

## `melian dismiss`

`melian dismiss <range|"#N"> <finding> --kind … --reason … --records <store>` reads the store and writes one record for each finding it dismisses. It needs no local review.

1. `--records` takes `dir:<path>`, as today, or `git:<remote>` for a pull request. A `git:` remote must be the pull request's own repository, over https or ssh, as `melian findings --records` requires. The command fetches the pull request first, so `revision` is its head now.
2. It refuses unless the base's `melian.yaml` writes `trust.writers: true`.
3. It computes the coverage answer at `revision` and names every report of the finding that the answer shows and no verifier refuted: each that stands, each fallen one still open, and each injection attempt that voids a read. It adds the reports of this revision's static checks and guardrails.
4. The findings merged into the one named, by one snippet, are dismissed with it, each in a record of its own, as today. `--only` dismisses the one alone.
5. It refuses a finding the store does not report, and one the verdict lists as refuted. A refuted report a trust floor keeps for a person to read is not refuted in that sense, and can be dismissed.
6. The same person repeating the same dismissal of the same reports at the same revision writes nothing.

If this machine holds a review of the head whose verdict has the finding, the command also records the dismissal there and decides that verdict again. Both happen or neither does, as today. That verdict may hold a finding only another round reported, which is now dismissed like any other. With no such review, the command says that the next round on this store reads the dismissal.

Without `--records` nothing changes: the dismissal stays on this machine.

## What happens to version 2

Version 3 replaces it for writing. Version 1 and version 2 records stay readable, under the rules they have. No stored record is rewritten, since a record is written once, so there is nothing to migrate. A test reads a store that main's code wrote.

A build that knows only version 2 refuses a changeset that holds a version 3 record, as every strict payload does. It fails closed.

## Keys

- **Dismissal record key.** Unchanged: the finding's ID. A record whose named report has another ID answers nothing.
- **A named report**, `{ round, record, finding }`, is a new key. A match decides that a dismissal answers that report. Left out: nothing of the report, since the hash covers its whole text.

## What this gives up

- **Dismissing a finding this machine alone holds, with `--records`, is refused.** Its round must be in the store first: `melian review --records`, or the relay. Today the dismissal's copy stands without it.
- **A dismissal needs its round for as long as it is read.** Records leave a store only with their whole changeset, so none is orphaned by Melian itself.
- **A force push can end one early.** If git no longer holds `revision`, the dismissal closes nothing, as a version 2 one does today.
- **A dismissed finding can come back after an edit elsewhere in its file.** The report falls, its lens owes the file again, and if the lens then says nothing the debt stays. Someone dismisses the fallen report, and does so again after each later edit to a file it cites. This follows [the ruling on fallen reports](2026-12-21-a-dismissal-may-end-a-fallen-sighting.md) and [the one that keeps a fixed finding owed](2026-12-20-a-fixed-finding-stays-owed-until-a-revert.md).
- **A dismissal written while an owed-only round runs makes that round's relay refuse.** The round is run again. [The owed-only decision](2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md) already names this.
- **A full review with no `--owed-from` does not read the store's dismissals**, as today.
