# A review with an unread file is not reviewed

Amends: [the decision that a budget's end counts, with a note](2026-11-29-a-budget-end-counts-with-a-note.md), a lens a budget stopped still counts only when it had read every file it must

Status: ruled by the maintainer on 26 December 2026, in the coordinator's session, for [issue #919](https://github.com/melian-agent/melian/issues/919): "A changed file a lens was meant to read and did not makes the review 'not reviewed', in every kind of review. A lens that reached its limit on findings, having read every file, still counts, with a note." How it is built is the builder's choice, by [the plan](https://github.com/melian-agent/melian/issues/919#issuecomment-8087963460) the coordinator agreed.

## Problem

A review could pass though a lens never opened a file it was given. Example: a lens reads 32 of 50 changed files, reports nothing, and its record reads `ran`. The review passes. A review of only what is still owed already caught this, since it asks what was read file by file. A full review did not ask.

## Decision

A lens that leaves a file unread records `ended`, so the review reads not reviewed. Its record names the files and says how to finish.

- **A file is read when its whole diff was delivered:** by `read_diff`, or in the prompt of a lens with no tools. Both kinds of review ask this of the same record of what was read.
- **A file the lens may skip does not count.** Its settings give the lens a floor of `skip` there, as the policy digest of an owed review reads them.
- **A budget is no excuse.** A lens that ran out of tokens, tool calls or findings with a file unread has not reviewed it. One that read every file first still counts, with its note.
- **A file no lens can read is not reviewed either.** `read_diff` cuts a diff row over 48 KiB. The record says that reviewing again will not help, and to leave the file out of the lens's paths.
- **The files it did read still count as read.** The record's cause is `unread` when nothing else ended the lens, and the coverage reader takes such a run as finished. So `--owed-from` owes only the files left. Without this, a change too large for one budget would start over at every review and never finish.
- **It is never reused.** A repeat of the review asks the lens again.

## Why the lens's record

The verdict, the shared records, a round read back from them and the rule for reuse all read a lens's check record. Putting the answer there means none of them needs a rule of its own.

A shared record holds no text, so it holds the cause as the code `unread` in the check's `reason`, as `unjudged` is held. It names no file: a round read back says that one was left, not which. A reader can still work it out. The record lists each file the run was shown and whether it saw it whole, and the policy says which files the lens covers; the coverage reader names the difference, which `melian coverage` prints. An older build does not know the code, so it refuses a round that holds one, which fails closed.

## What it gives up

- **More reviews read not reviewed.** Before a lens was told what it had not read, 48 of 169 full reviews left a file unread. [The reminder](2026-12-26-a-lens-is-told-once-what-it-has-not-read.md) is meant to leave few. This rule waits for a count of ordinary reviews that shows it does.
- **A generated file with one very long line needs a setting.** The team leaves it out of its lenses' paths, on the target branch, so a change cannot leave out its own file.
- **A review an older build stored keeps its verdict.** Its lens records did not say which files the lens was given, so nothing can tell. A pull request's status does not rest on that verdict alone: [pull request #944](https://github.com/melian-agent/melian/pull/944) holds it file by file across all its reviews, and a file no record shows as read stays owed.

## Tests

`packages/pipeline/test/unread-reminder.test.ts` holds each rule. The shared fake model now reads the files a lens is told of, so a scripted lens that reads nothing becomes one that reads everything; `ConversationScript.reading` chooses otherwise. 80 existing tests changed: those whose lens stopped with a file unread now expect `ended`, and each limit keeps a test whose lens read every file first and still counts.
