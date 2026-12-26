# A verifier and a second read check a fix

Choice: every review that acts on a store's answer asks the verifier about each open finding it has not been asked about at this commit. What the verifier says, and whether the code the finding cites has changed, decide it:

| The verifier says | The code the finding cites | Result |
| --- | --- | --- |
| Gone | changed | Closes once the lens that found it has read the same code again, in a finished run that reached no budget, and no run of it on that code reported the finding, whether or not a round names that run |
| Gone | not changed, or in a file no lens reads | Closes as a refuted finding. One the trust floor protects still waits for a person |
| Still there, or could be | either | Counts at this commit, at its severity |
| Nothing | either | Stays open, and the review says what it waits for and the command that ends it |

Why: a lens's silence is not evidence of a fix, and one model's word is one look. Example: `correctness` reports that `src/cart.ts` divides by a total that can be zero. The author edits the line. The verifier reads the finding's own words, the diff since, and the code, and says the problem is gone. `correctness` then reads `src/cart.ts` again and reports nothing. Two looks at the same code agree, so the finding closes.

The maintainer ruled "Checker plus reread" on 2026-12-25, in the coordinator's session, [recorded on issue #895](https://github.com/melian-agent/melian/issues/895#issuecomment-8072842044), and "Fix check everywhere", that every review asks about the findings still open, [recorded there too](https://github.com/melian-agent/melian/issues/895#issuecomment-8077694462). The rest is the coordinator's or the builder's choice.

Amends: [a lens checks a fix, and the verifier confirms it](2026-12-20-a-lens-checks-a-fix-and-the-verifier-confirms-it.md), all of it but what "What survives" below lists: no lens is asked whether a finding is fixed
Amends: [a fix and its doubt share one finding key](2026-12-24-a-fix-and-its-doubt-share-one-finding-key.md), the lens's `checked` entry, and that a doubt lapses once its own files change: a new line the verifier names, or the loss of a line the finding cites, answers it
Amends: [the coverage reader's rules](2026-12-12-coverage-reader-rules.md), how a lens variant's debt for a fallen sighting ends
Amends: [a fixed finding stays owed until a revert](2026-12-20-a-fixed-finding-stays-owed-until-a-revert.md), the check it leaves to [issue #855](https://github.com/melian-agent/melian/issues/855)
Amends: [a round acts on the answer it rebuilt](2026-12-19-a-round-acts-on-the-answer-it-rebuilt.md), a finding whose file its lens no longer covers
Amends: [what the sighting rules settle and leave](2026-12-21-what-the-sighting-rules-settle-and-leave.md), a finding whose file its lens no longer covers
Amends: [a review on the store's answer decides as a later reader does](2026-12-25-a-review-on-the-stores-answer-decides-as-a-later-reader-does.md), a finding whose file its lens no longer covers
Amends: [a confirmed fix check retires the trust floor](2026-12-21-a-confirmed-fix-check-retires-the-trust-floor.md), the two looks it rests on are the verifier's answer and the lens's second read
Amends: [a lens may call untested behaviour fixed by reading](2026-12-21-a-lens-may-call-untested-behaviour-fixed-by-reading.md), the verifier gives that answer, and names the test

## A "gone" must answer every "still there"

A verifier errs now and then. Asked about the same code at every push, it will one day say "gone", and a real finding closes with nothing fixed. So a refutation counts only when it does all of this for each earlier answer that the problem was there, whichever verifier gave it:

- It names that answer's verification record, in `doubts`.
- It cites every file that answer rested on, as the file is now.
- It names, as its cause, a line at the head that is new since that answer; or a line the finding cites was deleted since. Nothing else will do: not another change to a file the finding cites, and not moving one.

Example: ten pushes each touch a comment in `b.ts`, and nine verifiers say the problem in `a.ts` is still there. The tenth says "gone" and names a line of `a.ts`. That line is not new, so the finding still counts. An honest fix in a file the finding does not cite, such as a new guard in the caller, closes it, since the verifier names the guard's lines. So does deleting the bad call the finding cites, though that leaves no line to name.

Git says which lines are new and which were deleted, by its own moved-line detection over the whole diff between two commits. A line that left one place and came to another moved: it is neither, in whatever file it now is and however it is indented. A changed line is one deleted and one new. A deletion counts only among the lines the finding cites, or the verifier could point at any. It must also be since that answer: a line already gone when a verifier said "still there" does not end the finding.

The coordinator chose this on 2026-12-26, in messages to the builder; it is no ruling of the maintainer's. Four narrower tests of the builder's had each fallen to a case it did not cover. They were every line of a new file, git's rename detection, git's blame, and whether a file the finding cites had changed. A push that only moves the file passes the last. Blame cannot see across a rebase. The moved-line detection compares two trees, so history does not matter. It reads every file as text, or a line moved into one with a NUL byte would pass as deleted. Past 64 MiB of diff nothing is known, and the finding waits.

One exception: a force push can take the commit of the "still there" from the clone, and then nothing can be compared with it. There, a file the finding cites that is still at its path at the head, with other content, is enough. A change to the base's copy alone is not. Without the exception, no fix pushed by a rebase could close a finding in such a clone. A fix that is not in such a file cannot be compared either, and its finding waits for a dismissal. An author can force a push on purpose, so this is a limit. It still takes a verifier to err, and, where the lens reads the file, the lens to say nothing.

`report_verdict` refuses such a refutation at once, so the verifier can look again, and the coverage reader checks it again from the records. A new verifier version owes the same: a finding an older one confirmed wrongly on unchanged code needs a dismissal.

## What ends a finding with nobody asked

- The change is undone: the finding's file held a change, and no file the finding cites holds one now. Restoring its own file alone does not count while the cause it cites elsewhere is still changed. A file that moved is not undone, though its old path is as the base has it, and where git cannot say whether it moved the finding stays open.
- Its lens reports the finding again at its severity or higher. The new report is then the open one.
- A person's dismissal, by [a dismissal names the reports it answers](2026-12-25-a-dismissal-names-the-reports-it-answers.md). It comes before a verifier's word. Where only other lines of a cited file changed, it waits for the lens to read the file again and say nothing. A verifier's "still there" does not end that wait, or the dismissal could never take effect. Once the lens has read it and reported it again, the verifier's word counts.

## What a verifier may not end

- **A finding a probe proved** stays open until a person dismisses it or the change is undone, since "805 drop fresh probes" stands. A dismissal that names it closes it, once a command can write one, which is [issue #925](https://github.com/melian-agent/melian/issues/925). [Issue #922](https://github.com/melian-agent/melian/issues/922) follows it up.
- **A report of planted text whose lines changed** waits for a person.
- **Any finding whose code changed, while the changeset holds a lens record before payload version 4 or an unanswered report of planted text.** Such a record cannot say what its lens met, and planted text could have steered the verifier. Either stops every fix check, by the maintainer's ruling "847 injection changeset" of 2026-12-19.
- **A finding its lens still reports in the code as it is.** Refuting that report keeps the earlier one's debt, by the maintainer's ruling "855 refuted resight keeps debt". No silent rerun of the same code ends it, at this push or a later one: a lens asked again until it says nothing would clear what it just reported. It ends once that code changes.

## A finding whose file left its lens's reach

A push can move a file to where the lens no longer looks, while the policy still has the lens. No lens will read it again, so the verifier alone is asked, by the coordinator's choice on [issue #895](https://github.com/melian-agent/melian/issues/895). "Gone" closes it as a refuted finding, and one the trust floor protects still waits for a person. "Still there" counts at its severity. A lens removed from the policy only advises, by the ruling "Removed lens advises".

## What survives

- A debt belongs to one variant of its lens, follows its file through a rename, and falls to every changed file where git cannot say.
- An answer is about one report: a lens record and the hash of the finding as that record holds it. A claim names each report it judged in `from`, and each earlier answer it outweighs in `doubts`.
- An answer holds while every file it cites is as it was.

## What this gives up

Two models can both be wrong, and for a changed trust finding nobody else reads it. A line copied from a file that still holds it reads as new, since git calls no copied line moved. It matters only once a verifier errs and names it. A fix whose every line was moved from elsewhere reads as nothing new, so the verifier must name a better line. A fix that only deletes lines the finding does not cite leaves nothing to name either, and waits for a dismissal. An edit to a cited line that fixes nothing counts as a change to it. A verifier is asked once more for each open finding at each new commit. A lens that reaches its budget every time never gives the second look, and its finding then waits for a dismissal.
