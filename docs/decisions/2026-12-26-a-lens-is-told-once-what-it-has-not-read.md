# A lens is told once what it has not read

Amends: [the decision that a budget's end counts, with a note](2026-11-29-a-budget-end-counts-with-a-note.md), what happens before a lens with budget left ends

Amends: [the ruling that a content filter's refusal moves a lens to its next model](2026-11-20-content-filter-refusal-fails-over.md), for this reminder alone

Status: for part one of [issue #919](https://github.com/melian-agent/melian/issues/919). The coordinator agreed [the plan](https://github.com/melian-agent/melian/issues/919#issuecomment-8087963460) on 26 December 2026; that is its choice of approach, not a ruling. The maintainer's ruling of the same day, that an unread file makes a review not reviewed, is part two. That the reminder asks one model is the maintainer's ruling too, "946 reminder stays", given on 27 December 2026 (his time) in the coordinator's session and [recorded on the pull request](https://github.com/melian-agent/melian/pull/946#issuecomment-8098081737).

## Problem

A lens says it is done while files it was given are unread, and nobody asks. In the 178 full reviews GitHub ran from 12 to 26 December, 259 lens runs did. For 256 of them no budget is recorded as having ended. The lens stopped by itself, mostly before test files and progress-log files.

Example: a change touches 50 files. The conventions lens reads 32, says "No findings", and its record reads `ran`. Eighteen files were never opened, with most of its budget left.

## Decision

When a lens ends its turn, Melian looks at which of the files its prompt gave it the lens has not read whole. If there are any, it names them once, in the same conversation, and asks the lens to read them and report what it finds. A lens that still skips them ends as before.

- **It never fails a lens that had finished.** The prober's and the planner's reminders fail their lens when no model answers, since what they ask for is owed. This one is not, so the first answer stands.
- **Only the model that answered is told.** The other reminders move along the route. Here a second model would become the one the lens is judged by, and a team's policy can refuse it, which would fail a lens that had finished. So when that model's content filter refuses, no second model is asked. The file stays owed. A later review gives it to the lens in an ordinary turn, where a refusal moves on as the ruling of 20 November says.
- **A reminder left unanswered does not count.** Before it asks, Melian stores in `told` what the lens had read and planned. If the model does not finish, both stand again. So a file the lens opened just before its model refused it does not count as read, and a later review still owes it. What the lens reported by then stays, and so does what it spent. A later review asks that lens again. The record says how many files it was told of, and whether the model refused the content.
- **The run stores the files it was given,** in `given`. The lens's own paths would name more: a review of only what is owed gives a lens some of its files. A run stored without the field gets no reminder.
- **Nothing is said to a lens that could not act on it:** one whose tokens ran out, even in its last answer, one that has made its last tool call, or one that has reported as many findings as its budget allows.
- **A file `read_diff` cannot show whole is left out.** A diff row over 48 KiB is cut, so that file never counts as read, whatever the lens does.
- **A planner is told after it has a plan and before its prober starts,** since it is the one that reads the change. It may record a better plan. One with no plan is asked for that alone, as before.
- **The names are quoted as text from the change,** each cut at 1 KiB and the list at 16 KiB. The message counts the names it leaves out.

## Why it names files and does not show them

Showing the diffs would save each lens one turn, about seven seconds. A file would then count as read because Melian sent it, and Melian would need a second way to record what was read.

## What it gives up

- **It costs more.** From the sizes of the files skipped, a review with a gap reads about 51,000 more tokens, for about $0.67 and 20 seconds. Averaged over all 178 reviews it is about $0.34. What a lens does with what it reads comes on top.
- **It can spend a budget the lens had left.** Such a run counts, with its note, but does not stand for a later review, which asks that lens again. A `quick` run that spends its budget so moves to the next level, as any `quick` run a budget ends does.
- **It can change what a review finds,** which is the point.
- Every lens is asked afresh once after the upgrade, as after any change to the review's code.

## Tests

`packages/pipeline/test/unread-reminder.test.ts` holds each rule above, and a crash inside the reminder, which resumes once. The shared test helper answers the reminder for a scripted lens unless the script asks to, since most scripted lenses read nothing.
