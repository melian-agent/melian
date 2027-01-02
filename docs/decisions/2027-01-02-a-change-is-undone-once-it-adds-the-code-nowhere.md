# A change is undone only once it adds the finding's code nowhere

Amends: [A verifier and a second read check a fix](2026-12-26-a-verifier-and-a-second-read-check-a-fix.md), what "The change is undone" means, and the second read for a finding whose file was put back

Status: the coordinator chose the rule on 2027-01-02, after an independent reader tried to break the plan, [on pull request #1059](https://github.com/melian-agent/melian/pull/1059#issuecomment-8302415363). The same day the coordinator agreed that it reads whole files, after three reviews found one weakness in reading added lines alone. The limits below let a finding end with less than the maintainer's rulings ask, or ask a person more than promise 6 does, so this does not merge before he accepts them.

It serves promise 6: a fix is checked, and undoing the change is enough by itself.

## Problem

Undoing a change ends its findings, with nobody asked. Melian called a change undone when the finding's file, and each file it cites, was as the base has it again, and git did not say that the file had moved.

Git pairs whole files. Code that leaves a file for part of another reads as no move at all.

Example: a change adds `src/cart.ts` with a divide by zero, and a finding is made on that line. The author moves the function, unedited, into `src/utils.ts` and deletes `src/cart.ts`. The finding ended, and the problem was still there.

## Choice

A change is undone only when none of the files it touches holds the code that the finding blames.

1. **That code** is each line the finding is on, and each line it names as the cause. Lines given as context do not count.
2. **A file holds it** when one of those lines stands in it more often than the base has it there. Each file counts by itself. So a line taken out of one file hides none put into another.
3. **A file also holds it** when every one of those lines stands in the files the change touches. Code can take the place of other code that had the same line, and the count is then level.
4. **Files are read whole, as bytes.** A diff shows neither the unchanged half of a split line nor anything of a file with a NUL byte in it. White space and characters that show nothing are left out on both sides. So moved code may be indented anew, split over lines, joined, or given a comment at its end.

When a file holds the code, the finding stays open and has gone to that file. Three things follow, as they do for a file git says moved:

- The verifier is asked.
- The finding's own lens owes that file a read. So both looks that close a changed finding are still needed.
- Where that lens reads none of those files, a person is asked, and no verifier.

**Where it cannot be told,** every file the change touches counts. There are four such cases:

- The finding's lines hold no letter or digit, such as a closing bracket.
- Its text was cut at 2 KB, and nothing stored of it is found.
- The change holds a submodule that is not as it was when the finding was made.
- Git could not read the files in time, or they come to more than 64 MiB.

[The rename rule](2026-12-20-a-fixed-findings-debt-follows-a-rename.md) stays beside it. A file renamed with the cited line edited holds that line nowhere, and only git's answer then keeps the finding open. The maintainer ruled on 2027-01-02 that the rename rule goes "only if the test passes", and that is the test it fails.

## What it costs

On 2027-01-02 the shared records held 65 findings that ended because their change was undone, on six pull requests. This rule keeps two of them open until they are answered, and at most one more for its cut text. Reading the files of the 12 revisions came to 13 MB, and half a second for the slowest. They are read only where some report's own files are all as the base has them.

## What was not chosen

- **Ask whenever the change has gained a file.** It asks about 63 of the 65.
- **Look for the lines among those the diff adds.** This was built first. Codex and two of Melian's reviewers each broke it with a line of which the file already held half, and the review of record with code that took the place of other code.
- **Git's own answer on moved lines,** which the verifier's rule uses. It asks about five of the 65, since putting a file back moves its old lines home too.
- **Ask when any one line stands in a file the change touches.** It asks about 16 of the 65, on lines such as `return true;`.
- **Compare the lines given as context.** They are not at fault, and match on lines such as `try {`.

## Limits, for the maintainer

- **Edited on the way.** When git sees no move, and each blamed line was changed, such as a variable renamed, the finding still ends with nobody asked. So it does when some of the lines were changed, and the rest had stood in that file before. A reviewer reads each file the change holds, unless the code left that reviewer's folders, and can report it anew. To chase such edits needs a list that grows, against promise 24.
- **An undo that needs an answer.** When someone undoes a change and adds the same common line elsewhere, the finding stays open until it is answered. If a verifier had confirmed it before, "gone" may not close it: git calls the deleted line moved, and the verifier then has to name a new line. A person may have to dismiss it. It was two of 65 here, and it is the safe side.

## Tests

In `packages/pipeline/test/coverage-reader.test.ts`, on a real repository, under "ends a finding unasked only once the change adds its lines nowhere", with the first limit pinned. "keeps a finding open when its author renames a file" holds why the rename rule stays.
