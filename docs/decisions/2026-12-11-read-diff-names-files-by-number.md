# read_diff names files by number

Status: the coordinator's answers on [issue #750](https://github.com/melian-agent/melian/issues/750), given on 2026-12-11 in its session, after the maintainer's "739 read" on 2026-12-11. They are choices of approach, not maintainer rulings.

Amends: [2026-12-07-a-lens-reads-the-diff-by-tool.md](2026-12-07-a-lens-reads-the-diff-by-tool.md), how a lens names a file to `read_diff` and how the "files read" record keys a file

## Problem

Two changed files could reach a lens under one name. The file list prints a control character as its escape, so `a<tab>b.ts` and a file literally named `a\u0009b.ts` print alike. Core writes a path that is not UTF-8 in percent form, so `caf\xe9.ts` is stored as `caf%E9.ts`, which is also the stored path of a literal `caf%E9.ts`. In the second case the stored keys match as well. `read_diff` could reach only one of the two, and the "files read" record, keyed by path, counted reading that one as reading both.

A file whose only change is its mode has no hunks, and `read_diff` answered "(no changed lines)", which says nothing of what did change.

## Choice

The file list gives each file a number: its 1-based place in the revision's full file list, the same whether the prompt lists every file or a subset. The listing shows a changed mode beside the path, such as `[3] modified run.sh mode 100644 -> 100755 +0 -0`. `read_diff` takes the numbers as integers in their own argument, `files`. One string is never either a number or a path, since a head chooses its paths and a file named `3` would bring the collision back.

`paths` stays, for a call replayed from a lens task stored before this change. It matches a stored path exactly and only when one file is stored under it. A path two files share is refused, and the refusal names their numbers. The fallback to a path's printed form is gone. A call that names both `files` and `paths`, or neither, is refused.

Each diff block's title, each "not reached" line and each "renamed to" line carries the file's number, so the next call can name it.

A file with no hunks gets one row saying what its status allows git to have changed. git writes a hunk for any change of content, so a modified, non-binary file with no hunks changed only its mode or type, and the row says so and points to the file list for the modes. A rename with no hunks moved with its content unchanged. An added or deleted file with no hunks was empty. A file that becomes a symlink has hunks, and reads as they are.

## The record

Each `diffRead` entry carries the file's number, `file`, beside the path, which stays for display. `DiffReads` keys entries by number. A path counts as read whole only when every file stored under it was read whole. An entry with no number, written before this change, counts as not read: a run main recorded loses its `read_diff` reads and keeps the files its prompt carried. The test reads a document main's own code wrote.

The lens document takes no new version. The field is optional, and an entry without it already reads as not read, so a migration would change nothing a reader sees. A version would only make an older build refuse to open the document. An older build that opens a newer store reads entries by path, as it always did, and so keeps the collision this change closes, but only for the two files that share a path.

This is a stored-shape change, and the brief's "no new stored field" is lifted for it alone, by the coordinator's answer of 2026-12-11.
