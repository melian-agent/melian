# A change is undone only once it adds the finding's code nowhere

Amends: [A verifier and a second read check a fix](2026-12-26-a-verifier-and-a-second-read-check-a-fix.md), what "The change is undone" means, and the second read for a finding whose file was put back

Status: the coordinator chose the rule on 2027-01-02, after an independent reader tried to break it, [on pull request #1059](https://github.com/melian-agent/melian/pull/1059#issuecomment-8302415363). The two limits below let a finding end with less than the maintainer's rulings ask, so this does not merge before he accepts them.

It serves promise 6: a fix is checked, and undoing the change is enough by itself.

## Problem

Undoing a change ends its findings, with nobody asked. Melian called a change undone when the finding's file, and each file it cites, was as the base has it again, and git did not say that the file had moved.

Git pairs whole files. Code that leaves a file for part of another reads as no move at all.

Example: a change adds `src/cart.ts` with a divide by zero, and a finding is made on that line. The author moves the function, unedited, into `src/utils.ts` and deletes `src/cart.ts`. The finding ended, and the problem was still there.

## Choice

A change is undone only when it also adds none of the code the finding holds at fault.

1. **That code** is each line the finding is on, and each line it names as the cause. Lines given as context do not count.
2. **A line is added** when the text of some part of the diff contains it. White space and invisible characters are left out on both sides. So moved code may be indented anew, split over lines, joined, or given a comment at its end.
3. **One line is enough.** The finding then stays open, and the verifier is asked.
4. **A line with no letter or digit is not compared,** such as a closing bracket. A finding with no other line is asked about.
5. **A file whose lines the diff does not show,** a binary file or a submodule, could hold the code. The verifier is asked, unless that file is as it was when the finding was made.

[The rename rule](2026-12-20-a-fixed-findings-debt-follows-a-rename.md) stays beside it. A file renamed with the cited line edited adds that line nowhere, and only git's answer then keeps the finding open. The maintainer ruled on 2027-01-02 that the rename rule goes "only if the test passes", and that is the test it fails.

## What it costs

On 2027-01-02 the shared records held 65 findings that ended because their change was undone, on six pull requests. This rule asks about two of them.

## What was not chosen

- **Ask whenever the change has gained a file.** It asks about 63 of the 65.
- **Git's own answer on moved lines,** which the verifier's rule uses. It asks about five of them, since putting a file back moves its old lines home too.
- **Compare the lines given as context.** It asks about more, on lines such as `try {`, and they are not at fault.

## Limits, for the maintainer

- **Every compared line edited.** When git sees no move, and each such line was changed on the way, such as a variable renamed, the finding still ends with nobody asked. A reviewer reads each file the change holds, unless the code left that reviewer's folders, and can report it anew. To chase such edits needs a list that grows, against promise 24.
- **One look, and not two.** When the verifier is asked here and says the problem is gone, that alone ends the finding. The file that was put back is no longer in the change, so its reviewer does not read it again.

A true undo can also be asked about once, when a common line is added elsewhere. That is the safe side.

## Tests

In `packages/pipeline/test/coverage-reader.test.ts`, on a real repository, under "ends a finding unasked only once the change adds its lines nowhere", with the first limit pinned in two forms. "keeps a finding open when its author renames a file" holds why the rename rule stays.
