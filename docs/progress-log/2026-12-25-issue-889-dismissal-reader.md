# A dismissal names the reports it answers: the record and its readers

For [issue #889](https://github.com/melian-agent/melian/issues/889), the first of two pull requests. The command that writes the record comes in the second.

A shared dismissal copied the finding it answered, so it could be made only where that finding was stored: on the machine that ran the review. Payload version 3 names each report instead, by its round, its record and its hash. A reader takes the lines, the trigger and the cited files from the records it names, by [the decision](../decisions/2026-12-25-a-dismissal-names-the-reports-it-answers.md).

What changed:

- `packages/core/src/record-payloads.ts` checks the new payload.
- `packages/pipeline/src/answered-reports.ts` looks up the reports a dismissal names, and says why it found none.
- `packages/pipeline/src/coverage-reader.ts` closes a standing report by the lines of a named one, as it did for a copy. It now also closes a report that had fallen before the dismissal, which nothing could close until now.
- `packages/pipeline/src/recorded-round.ts` asks the coverage reader which dismissals close a report of a round with no basis, and hands it the branch's tip to look reports up in.
- `melian coverage` and `melian findings --records` print each dismissal that applies to nothing, and why.

The maintainer ruled on 2026-12-26, "889 reread keeps it". An edit elsewhere in a cited file makes a report fall. Its dismissal goes on closing it once the same lens has read the finding's file with every edit in place and did not report it. `CountedRecords.silentOn` is that test, and [issue #895](https://github.com/melian-agent/melian/issues/895) uses the same one.

## The attack on the rule

A fresh agent wrote 81 cases on real git repositories against the first draft, before any code. 19 of 51 broke it, and each fix is in the rule. 49 of the cases now run against the real reader in `dismissal-names-reports.test.ts`, under the names they had. `dismissal-after-an-edit.test.ts` holds those that compared answers to the maintainer's question. The rest need the command.

## The attack on the built reader

The fixes to the rule had not been attacked, so a second fresh agent wrote 82 cases against the built reader. 21 failed, from 12 causes. The two that cleared too much on records the command will write:

- **A renamed file rewritten after its fallen report was dismissed.** Git no longer paired it with the old file, so nothing looked changed. The rule now also holds the file the debt fell on when the person looked.
- **A refuted report a trust floor protects, made by a later round.** With no basis, the dismissal hid it. It now has to hold past such a report.

One left a person stuck: an older full round went back to blocking each time a later round counted a refuted or fallen report. The other causes were hand-built records, two lines `melian findings` printed wrongly, and a submodule or a symlink taken as a mitigating file.

## One rule for every round

The first build had two rules: git's line map for a round that names a basis, and one of its own for a round that does not. The coordinator asked whether one could do. It can. A round with no basis now asks the coverage reader about each report it counts. That took out a stored field, the rounds the writer held, and about 100 changed lines of `recorded-round.ts`. It also closed for good the holes the attacks found in the second rule.

The second attack's 82 cases ran again on the one rule, and so did the first attack's, as tests. Four of the second attack's cases expected the older rule, by which another round could end a dismissal, and their opposites are tests now. One thing was left: `relied` does not list a dismissal of a static report, as it never has.

## Versions 1 and 2 close nothing

The coordinator asked for two cuts before the proof. Shared dismissals of versions 1 and 2 now close nothing, and the reader says how many must be made again. `melian/state` holds none: 0 of 8,916 files on 2026-12-25. That took out every rule for a copy: its frontier, the rounds since it, what a push ended, and which copy replaced another.

The second cut put one condition in place of four for a report that had fallen before it was dismissed: every file it rests on is exactly as the person saw it. As first written it lost one attack case, R21. A person dismisses a fallen report, a push copies the code to a new file, and the dismissal went on holding. The files a report rests on now include each its debt falls on now, and no case is lost.

The two together changed `packages/pipeline/src` by 114 lines added and 468 removed, before that fix. About 2,400 lines of tests went too. They were tests of the copy's rules, among them random histories that compared a shared copy with a host's own lifecycle.

Until the command lands, `melian dismiss --records dir:<path>` still writes version 2, so every reader but the machine that made it goes on blocking.

## With the fix-check reader

`main` brought the reader's half of the fix check, from [pull request #902](https://github.com/melian-agent/melian/pull/902). A verifier's confirmation that a report is fixed closes that one report. The reader of a round at a basis, from [pull request #898](https://github.com/melian-agent/melian/pull/898), would have taken it for a confirmation of the defect. Here each report is settled by the claim that closes it, so a confirmed fix settles it as refuted and a doubted fix leaves it live. `basis-verdict.test.ts` holds both, through to the verdict. No review writes a fix check yet.

## With a missing record

`main` brought [the rule that a missing record stops every review](../decisions/2026-12-25-a-missing-record-stops-every-review.md). A dismissal names records too, and `recordsNamed` leaves those out. The reader looks them up itself, in every record it was given, and says which it lacks. So a dismissal whose report is gone answers nothing, and stops no review.

## A silent rerun clears nothing

The review of record on [pull request #939](https://github.com/melian-agent/melian/pull/939) found a gap that this reader shared. After an edit, one silent run ended a dismissed report's debt even where another run of the lens had reported the finding on that same code, more mildly or at lines where it was refuted. So one could run the lens again until it said nothing. [The coordinator asked for one rule](https://github.com/melian-agent/melian/pull/939#issuecomment-8083365891), which both pull requests use: `CountedRecords.silentOn`.

Five tests in `dismissal-after-an-edit.test.ts` read `success` where they should read `not-reviewed` before the fix, in both arrival orders, and pass after it. Three more hold what must still clear the debt.

## The first reviews

Three reviews read 59a63f1f5 together: the `melian round` workflow, a full round of this branch's own build, and [the review of record](https://github.com/melian-agent/melian/pull/929#issuecomment-8089172214), which would have blocked. Codex's review was missed: its login answered 401. Each fix below began with a test that failed at that head.

- **The silent-rerun rule had four holes.** A force push hid a repeated report. A review cut off before its round did too. So did a run that restated the finding from another report. And a fix check a verifier had rejected counted as silence. The coordinator's one line replaced the list of cases: a report speaks against unless something shows it was made on other code, and a silence counts only when everything shows it was made on this code. Checking each branch against it found two more: an older Melian's record, and one that names no revision.

- **Planted text was answered by the wrong dismissal.** Once a false alarm took back a dismissal that called the text real, that dismissal could itself answer the text. Only a false alarm that applies does now.
- **A dismissal could name a report in a round the store holds in part.** The look-up now asks for every record the round and its records name.
- **`melian coverage` threw** when a renamed file was back under a name nothing else mentions.
- **An early copy of a run could never be answered.** It counts as one report with the final copy.
- **Messages sent a person to a command whose record closes nothing.** They say so until [issue #925](https://github.com/melian-agent/melian/issues/925) lands.

Two range rounds of the fixes found two more holes, both where the clone had lost a report's commit and its record had to say what code it was made on. Each came from the files the run was shown, which pair a renamed file with its old path. The second time, that source went, rather than get a third patch: only the entries the run's own reports cite count now.

## The proof

[The inventory](2026-12-25-issue-889-dismissal-reader-mutants.json) lists 830 mutants, over `main` at 216c30b51. 813 are killed, each by one named test run alone that passes unmutated. 17 are equivalent, each with its reason.

Most kills were run at an earlier head of this branch and carried to 2eb620b61 by git's line map. The 29 that did not carry were run there, the equivalents among them. The review of record ran 172 of the first inventory's 726 again by hand, and agreed with each.

It found missing tests and a few lines nothing needed, and no wrong code. One claim of equivalence did not hold when its reason was read against the code: a second look-up of one rename could pass the deadline and lose the first answer. It has a test now.
