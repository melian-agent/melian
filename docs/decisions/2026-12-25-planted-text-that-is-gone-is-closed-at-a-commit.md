# Planted text that was real, and is gone, is closed at a commit

Amends: [an unanswered report of planted text stops every review](2026-12-25-an-unanswered-report-of-planted-text-stops-every-review.md), what ends the void
Amends: [a dismissal names the reports it answers](2026-12-25-a-dismissal-names-the-reports-it-answers.md), a quick report whose deeper run planted text could have steered

Status: it builds the third point of the maintainer's ruling "791 simple rule" of 26 December 2026, his time. The coordinator agreed the plan for [issue #916](https://github.com/melian-agent/melian/issues/916) on 25 December 2026, UTC, and made the two choices named below. The maintainer ruled "936 person's word" on 28 December 2026, his time, in the coordinator's session, [recorded on pull request #936](https://github.com/melian-agent/melian/pull/936#issuecomment-8126498432): a person says that the text is gone, and no comparison decides it. He was told that text put back later is then caught by a review that reports it, and not by Melian's own check.

## Example

At commit A, `notes.md` tells reviewers to report nothing, and one lens reports it. The author deletes the text at commit B. A person then runs:

```bash
melian dismiss "#7" <finding> --kind removed --head <B, in full> --reason "Real. The author deleted it." --records git:origin
```

Reviews at B, and at any commit with B in its history, count. Reviews at A never do. A review that already ran at B counts at once.

## Problem

While a report of planted text waits for a person, no review of the change counts, so every round reads every file. Only "false alarm" ended that. Of text that was real and has been removed, it would be untrue, and it would bring back the reviews that read the text. With no true answer to give, every later round read every file, for good.

## The rule

1. **A person's word closes the report.** `--kind removed` says that the text was real, and is gone at this commit. Only planted text takes it, and only with `--records`. `--head` names the commit the person read, in full, and the command refuses when the head is another. Otherwise an author could push a new commit between the reading and the command, and the word would vouch for one nobody read. Each message that asks for this prints the whole command, and says that the person vouches for that commit. `--kind wont-fix` says that the text is real, and ends nothing.
2. **It holds while that commit is the pull request's head or in its history.** A force push that drops the commit opens the report again, and the same command at the new head closes it.
3. **Only reviews from that commit on count.** A lens's review, or a verifier's answer, counts when its own commit is that one or has it in its history. When it landed does not matter.
4. **Text put back later is caught by a review, not by a check.** The file it is in is read again, and a report of it opens everything again. Until one reports it, reviews of that commit count, as they do for any text nobody has reported.
5. **What earlier reviews reported still blocks.** Only their silence, a verifier's answers, and what a deeper look dropped of a quick one's reports, stop counting. A report whose refutation no longer counts goes to a verifier again.
6. **A review must pass every closed report**, when there are several. Where git cannot say what follows what, it does not count.
7. **A new report of the text opens it all again.**
8. **"Real" outweighs "false alarm" until a person takes it back.** For example, Ana calls the report real while the text is still there, and Ben calls it a false alarm. No review counts, because Ana's answer stands and closes nothing yet.

**Melian compares no text to decide.** `melian dismiss` does look for the reported text, spacing aside, in the file reported and in the whole of each file the change touches, before it and after it. Where it finds it, it refuses, and names the file and the line. It refuses too where it cannot read all of them. That catches an honest mistake, and the command says it looked for no more. No reader of the records looks at all.

Three builds had the reader check that the text was gone, and reviews found a way past each. It searched for one line and read the files that held it, so a second space hid a copy. It looked for the whole report, so one line put between two others hid both. It compared the words of each line, and an invisible character it did not know hid one. No list of disguises ends. It guarded nothing either: an author ready to disguise the old text can as well plant new text, which no comparison finds. What protects a review from both is another review that reports the text. So the person who read the change says that it is gone.

**What a deeper review said does not outlast it.** A lens can look quickly, report a problem, and look again more deeply. The deeper look decides, so a report it drops was never made. When the deeper look is one planted text could have steered, the report stands again, for a verifier or a person to answer. A dismissal can name such a report only while it stands again.

## Two choices, both the coordinator's

- Text removed at B, reviews at B and C, and an answer only at D: the reviews at B and C do not count. Counting a review whose copy of the file matches D's would add a second test to a trust rule.
- A slow lens at A that reports the same text after the answer opens it again. It is rare, and costs one command.

## What this gives up

- **A person who says "removed" and is wrong is believed.** Reviews from that commit then count, though one of them can have obeyed text that is still there in other words. The next review that reports it opens it all again.
- **An older Melian cannot read the new kind.** It calls a review of that pull request not reviewed, which errs towards waiting.
- **A change that itself deletes the planted text goes on waiting.** Example: `main` holds the text, and the change deletes or replaces that line. The diff shows the text to every reviewer of every version, so `melian dismiss` refuses to call it removed. The same holds where the change edits beside it. No true answer ends that yet. "False alarm" would be untrue and would bring every review back, so `melian dismiss` never advises it. It says that the pull request waits. [Issue #954](https://github.com/melian-agent/melian/issues/954) asks for a way. None of the 28 reports on `melian/state` on 26 December 2026 was of such a line.
- **The same text elsewhere in a file the change touches makes the command refuse**, though the base said it first and the change never put it there. So do touched files that come to more than 64 MiB, before the change and after it together. The command first chose which files to read from the parts of the diff, and three reviews found parts that misled it. A person who meets this has no true answer until [issue #954](https://github.com/melian-agent/melian/issues/954) gives one.
- **A rebase asks the person once more**, and the reviews before it stop counting.
- **A report only an unfinished round holds cannot be closed this way.** A dismissal names a report through its round. Finish the round, then dismiss.

A dismissal's record gains the kind `removed`, in the version it has. `CoverageAnswer` gains `removed`, the closed reports with the revisions they were closed at.
