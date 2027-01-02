# A move that git cannot see can read as an undone change

Amends: [A verifier and a second read check a fix](2026-12-26-a-verifier-and-a-second-read-check-a-fix.md), "A file that moved is not undone"

Status: the coordinator agreed on 2027-01-02 to keep the rename rule and to name this limit, [on issue #1055](https://github.com/melian-agent/melian/issues/1055#issuecomment-8300157557), and is asking the maintainer to accept the limit. He has not answered, and this does not merge before he does.

It serves promise 6: a fix is checked, and undoing the change is enough by itself.

## Problem

Undoing a change ends its findings, with nobody asked. Melian calls a change undone when the finding's file, and each file it cites, is as the base has it again. A file that moved looks the same from its old path, so Melian asks git whether it moved.

Git answers by likeness. It calls a file moved only while about half of it is unchanged. So two moves read as an undone change, and the finding ends unasked with the problem still there:

- **A rename with a rewrite.** The change adds `src/cart.ts`, and a finding is made on it. The author renames it to `src/basket.ts` and rewrites more than half of it.
- **A copy over a similar file.** The author copies the code over an existing file much like it, and puts the old file back.

## Choice

Keep the rule that [follows a finding through a rename](2026-12-20-a-fixed-findings-debt-follows-a-rename.md), and accept these two as its limit. A reviewer still reads each file the change holds, so it can report the problem again, as a new finding. Nobody checks the old one.

## Why the rename rule stays

The maintainer ruled on 2027-01-02: "drop it only if the test passes". It does not. Without git's answer, an author who renames a file the change added ends its findings by the rename alone. Moving the file, or editing the cited line on the way, does the same.

## What was not chosen

**Ask a verifier whenever the change has gained a new file.** It would close both forms, and it was tried in place of the rename rule. It was dropped for three reasons:

- It asks about honest undos. The shared records hold 52 findings that ended because their change was undone. In 50 of them the change had gained another new file since. Git reports no move or copy behind any of the 52.
- It misses code moved into a file the change had already touched, which git's answer catches.
- Git's answer feeds three more rules, so the lookup would stay: the file's reviewer reads it again under its new name, a file moved out of its reviewer's folders waits for a person, and a dismissal lapses when the code turns up in a file that person never saw.

## Tests

In `packages/pipeline/test/coverage-reader.test.ts`, on a real repository: six renames that keep a finding open, and the two forms of the limit, each pinned as it is today.
