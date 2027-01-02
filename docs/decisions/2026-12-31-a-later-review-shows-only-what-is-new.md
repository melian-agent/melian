# A later review shows a reviewer only what is new

Amends: [a lens reads the diff by tool](2026-12-07-a-lens-reads-the-diff-by-tool.md), what counts as read for a file its lens has read before
Amends: [coverage is by file content](2026-12-07-delta-review-is-coverage-by-file-content.md), what a changed file owes a lens that has read it
Amends: [the coverage reader's rules](2026-12-12-coverage-reader-rules.md), which of a lens's runs cover a file

Status: the maintainer ruled "New lines, full read by choice" on 1 January 2027 (his time), in the coordinator's session, [recorded on issue #983](https://github.com/melian-agent/melian/issues/983#issuecomment-8262261654). The four cases below in which a whole diff is shown are the builder's proposal, which the coordinator accepted. Only the ruling is his.

## The ruling

After its first full read of a file, a lens has read the present version once it has been shown every line that changed since. What else it opens is its choice. A person can ask for a full read of everything. Nothing requires one before a merge.

## Why

Once a file changed by one line, every lens that had read it was given its whole diff against the base again. In the third review of [pull request #966](https://github.com/melian-agent/melian/pull/966), the lenses were shown 8,992 lines between them, and 144 were new. That review cost $16.96.

[The trial](https://github.com/melian-agent/melian/issues/983#issuecomment-8262101098) reviewed five past fixes both ways. On the three compared for cost, the same lenses cost $9.69 in place of $28.50. On what the fixes changed or caused, they found 8 real problems and today's way 6.

**What it gives up.** Of the problems there before the fix, new lines alone found 2 and today's way 19. So a problem the first read missed is less often found later. This serves promise 7 of [what Melian promises](../promises.md) at some cost to promise 18, and the maintainer was told so.

## When a lens is still shown the whole diff

1. **It has no read to start from.** It never read the file against this base side, or its run did not finish, or read it in part, or under other rules, level or model than would count now. Or git no longer holds the version it read.
2. **It has an unsettled report of its own whose code changed.** The report closes only when a verifier says the problem is gone and its lens has looked again in silence. A lens shown one line at the top of a file has not looked at line 300. So only a run shown the whole diff counts as silent.
3. **No earlier review counts at all:** a report of planted text is unanswered, a record is missing, or the change has several merge bases.
4. **The new lines would not help.** They are no fewer than the whole diff, or the change has none to show, such as a changed mode or a binary file.

A base side that changed is in the first case for a reason. When `main` deletes a line the branch keeps, the branch's file is as it was, and that line is now new to the change.

There is no limit on the number of steps. The first read was of the whole diff, and each step shows every line changed since a version already read, so no changed line goes unshown.

## Who decides

`CoverageReader` alone says which versions of a file a lens has read, from the records and never from git. An answer's row lists them in `read`, by commit. A review picks, of those git still holds, the one with the fewest new lines. Any of them will do, so which record landed first decides nothing.

A lens record states the version each file's lines were compared with, as `since`. The reader counts such a read only when that version was itself read, back to a whole diff. The record is payload version 5, and only a run shown new lines writes it. An older Melian refuses it, rather than take a few lines for a whole diff, and still reads every other record.

The input on which the two could disagree: a report on line 300, and a fix that changes line 10. Were the review to show one line while the reader asked for a whole read, the file would stay owed for ever. Were the reader to take the one line, a silence would close a report nobody looked at. A test holds each.

## Two kinds of review, one rule

A review that acts on the stored reviews shows each lens what it has not read, new lines included. A review that acts on none shows everything. `--owed-from` asks for the first, and the `melian round` workflow's `owed`; leaving it out asks for the second, and the workflow's `full`. Nothing else decides it, so a later way to ask, such as a comment for [issue #989](https://github.com/melian-agent/melian/issues/989), means the same.

A review that showed only new lines says so, and says how to have everything read again.
