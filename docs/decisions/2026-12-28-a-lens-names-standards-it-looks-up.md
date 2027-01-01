# A lens names the standards it looks up, and a changed one reopens no file

Amends: [A file's policy digest names the standards that apply to that file](2026-12-12-a-file-digest-names-its-own-standards.md), "A file's policy digest hashes, for each lens, the standards that apply to that file alone"
Amends: [the chain decision](2026-12-06-delta-review-is-a-chain-of-reviewed-ranges.md), rule 5's "the standards each read"
Amends: [An account names its resolution policy](2026-11-16-account-names-its-resolution-policy.md), what an account names

Status: the maintainer ruled "Fewer rules, once" and "Guidelines don't reopen" on 28 December 2026 (his time), in the coordinator's session, [the second recorded on issue #969](https://github.com/melian-agent/melian/issues/969#issuecomment-8136749552). The rest is the builder's, which the coordinator agreed. It serves promises 1, 7 and 13 of [what Melian promises](../promises.md).

## Problem

A lens got all the standards of the files it covers, or none. Our conventions lens got about 160,000 tokens of them for an average change, before it saw any code, and two thirds of its past findings quoted 5% of that. Over ten past changes it cost a third as much with that 5% alone. It found as many serious problems and about a third fewer minor ones, and read every file, by [the test](https://github.com/melian-agent/melian/issues/957#issuecomment-8136217425).

The size had a second cost. A file counts as read only while the standards its lens read for it are unchanged. Of the 60 merges to `main` before this decision, 46 changed one. Each would have made the lens read files again on every open pull request.

## Choice

- **A lens's file may list what it looks up:** `standards: { name: [...] }`. A name is a path glob from the repository's root, with `#` and a heading for one section of a file. What no name matches is carried, as before. `true` stays the default.
- **The Markdown parser finds a section.** It runs to the next heading of its depth or less, and a heading inside a code block is none. A heading the file no longer has names nothing, so the text is carried: that costs more and hides nothing.
- **Text leaves the prompt only when the lookup gives it back.** Before a text leaves, Melian asks for it as the lens would: by the name on the list, through the functions that serve `read_standards`, page after page to the end. Only exactly that text, given back, lets it go. Anything else is carried: the second of two headings alike, a file whose name another file's section has, a name too long for a call or with a character that does not show, a line too long to serve. Reviewers found four such cases one by one before this rule replaced a condition for each.
- **The list has a bound of its own,** 64 KiB. A file whose names no longer fit is carried, under the bound on carried text.
- **The lens is told each name and title, and reads one with `read_standards`.** The text comes from the source the review's standards come from. On GitHub that is the target branch, so the change cannot edit the rule it is judged by. A review whose standards come from the head or the working tree reads the change's own text, as it does for what it carries, and the lens is told so. The tool checks the text against the hash the review took. When it cannot give the text, it says so, and says not to take that for "no rule". Its check then ends incomplete, so the review reads as not reviewed and says which standard was missed, and the shared records leave its files owed. Promise 13 asks for that. The test "says plainly that a standard could not be read", in `packages/pipeline/test/named-standards.test.ts`, holds all three.
- **A named standard that changes reopens no file.** The policy digest holds what the lens carries and the names of the rest, and not their text. A change to a rule it carries, or to the list, still makes it read the files again.
- **A repeat of the same review does ask the lens again,** since the run could have read any of them. The lens request holds each name with the hash of its text.
- **The round's account names the commit its policy came from,** as `policy`, from payload version 5. So a reader can see what text a named standard had when a review ran. `melian records relay` refuses an account that names any commit but the approved base.

## Our own reviewer

`.melian/lenses/conventions/LENS.md` names the guidelines and the four sections of `AGENTS.md` about process. On seven past changes it found 3 of the 5 serious problems the original reviews found, and 2 they missed, for $12.09 against $28.58. Both it missed were sentences in a guideline that the change had made wrong. A sharper instruction was tried on one of them and did not help, so the wording that was judged ships, as [the issue records](https://github.com/melian-agent/melian/issues/969#issuecomment-8140050284). Someone who did not build it judges its first ten pull requests, and counts apart each guideline a change left out of date.

**To go back,** delete `standards` from that file.

## What it gives up

- A pull request reviewed before a guideline changed is not checked against the new text. Of 868 past findings, 28 quoted a rule in a guideline, and one of those was serious. The maintainer was told so.
- A lens can miss a rule it does not think to look up.
- Standards a caller hands `reviewChangeset` as bare sections have no source to read again, so a lens carries them all.
- A probing lens's prober is offered no lookup. It reads the plan, and its planner has looked.

## The other ways

- **Reopen a file only when the run had opened the changed standard.** In the test, every run on a change that touched a package opened some of them, most of them all, so it would save almost nothing.
- **Move the sections to files of their own.** Then going back is a second move. A list in the lens's file goes back with one edit.
