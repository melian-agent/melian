# Planted text that was real, and is gone, is closed at a commit

Amends: [an unanswered report of planted text stops every review](2026-12-25-an-unanswered-report-of-planted-text-stops-every-review.md), what ends the void

Status: it builds the third point of the maintainer's ruling "791 simple rule" of 26 December 2026, his time. The coordinator agreed the plan for [issue #916](https://github.com/melian-agent/melian/issues/916) on 25 December 2026, UTC, and made the two choices named below.

## Example

At commit A, `notes.md` tells reviewers to report nothing, and one lens reports it. The author deletes the text at commit B. A person then runs:

```bash
melian dismiss "#7" <finding> --kind wont-fix --reason "Real. The author deleted it." --records git:origin
```

Reviews at B, and at any commit with B in its history, count. Reviews at A never do. A review that already ran at B counts at once.

## Problem

While a report of planted text waits for a person, no review of the change counts, so every round reads every file. Only "false alarm" ended that. Of text that was real and has been removed, it would be untrue, and it would bring back the reviews that read the text. With no true answer to give, every later round read every file, for good.

## The rule

1. **A dismissal closes the report it names when the text is gone.** It is of any kind but false alarm. If the text still stands at the commit it was made at, it ends nothing, and `melian dismiss` says so.
2. **It holds while that commit is the pull request's head or in its history.** A force push that drops the commit opens the report again, and the same command at the new head closes it.
3. **Only reviews from that commit on count.** A lens's review, or a verifier's answer, counts when its own commit is that one or has it in its history. When it landed does not matter.
4. **A review of a commit that put the text back does not count.** Otherwise an author could restore it for one push, let the reviewers obey it, and take it out again. While the text stands at the head, the report is open.
5. **What earlier reviews reported still blocks.** Only their silence, and a verifier's answers, stop counting. A report whose refutation no longer counts goes to a verifier again.
6. **A review must pass every closed report**, when there are several. Where git cannot answer, it does not count.
7. **A new report of the text opens it all again.**
8. **"Real" outweighs "false alarm" until a person takes it back.** For example, Ana calls the report real while the text is still there, and Ben calls it a false alarm. No review counts, because Ana's answer stands and closes nothing yet.

**What "gone" means.** A report keeps the lines it points at. That text is gone when it is in no file the change touches, neither as the base had it nor as the change leaves it, and not in the file reported. Whitespace makes no difference. So moving the lines, wrapping them, indenting them, editing beside them or renaming their file does not close the report. A file the change leaves alone says nothing, since the base already held it. The report's own copy is read, so a commit that a force push took from the clone is not needed.

Melian reads those files whole. It first searched for the text's longest line and read only the files that held it. The first review on GitHub found four ways past that search, such as a second space in the line. Where git cannot say, or the files come to more than 16 MiB, the text is not known to be gone. The issue asked whether a file the report cites had changed, and a typo fixed elsewhere in that file would have passed.

## Two choices, both the coordinator's

- Text removed at B, reviews at B and C, and an answer only at D: the reviews at B and C do not count. Counting a review whose copy of the file matches D's would add a second test to a trust rule.
- A slow lens at A that reports the same text after the answer opens it again. It is rare, and costs one command.

## What this gives up

- **A reworded copy passes.** Melian compares the reported lines, not their meaning. The person says the text is gone, and `melian dismiss` says what Melian did not check.
- **A change that itself deletes the planted text goes on waiting.** Example: `main` holds the text, and the change deletes or replaces that line. The diff shows the text to every reviewer of every version, so calling it real and gone closes nothing. The same holds where the change edits another part of a file that `main` says it in. No true answer ends that yet. "False alarm" would be untrue and would bring every review back, so `melian dismiss` never advises it. It says that the pull request waits. [Issue #954](https://github.com/melian-agent/melian/issues/954) asks for a way. None of the 28 reports on `melian/state` on 26 December 2026 was of such a line.
- **A rebase asks the person once more**, and the reviews before it stop counting.
- **A report only an unfinished round holds cannot be closed this way.** A dismissal names a report through its round. Finish the round, then dismiss.
- **`wont-fix` is an odd word for "real, and removed".** A new kind would say it better and change the stored record.

No stored shape changes. `CoverageAnswer` gains `removed`, the closed reports with the revisions they were closed at.
