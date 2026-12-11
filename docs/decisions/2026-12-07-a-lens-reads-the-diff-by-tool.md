# A lens reads the diff by tool

Status: the maintainer said "files go" on 2026-12-07, in the coordinator's session, after the experiment [issue #738](https://github.com/melian-agent/melian/issues/738) records. The coordinator approved the builder's plan for it on the issue; the rules below on what counts as read are the coordinator's answers, not maintainer rulings.

Amends: [2026-11-08-restore-enclosing-functions-clauses.md](2026-11-08-restore-enclosing-functions-clauses.md), where the function blocks sit for a lens with tools

## Problem

A lens's opening prompt quoted every changed line, up to 200 KB. A larger change was cut, and the lens was told to read the rest with `read_file`, which returns the head's text and no diff. So a lens read a large change one way and a small one another, and Melian could say only which files' diffs the prompt carried whole, not which a lens read. The planned delta review by file content, [issue #723](https://github.com/melian-agent/melian/issues/723), needs the second.

## Choice

A lens that lists any tool, and the planner of a probing level, get a prompt that lists each changed file with its status and its count of added and removed lines, and quotes no hunk. They read the diffs with `read_diff`, which takes files by their keys, the path the list gives each, or that path as the list prints it, and refuses any other.

## Several files a call

The first form of `read_diff` read one file a call, and every call counts against the lens's tools budget, as any read does. A lens at `quick` has 30 calls, so it could not read a change of 31 files, where the quoted prompt had carried up to 200 KB of diff for no calls at all. The coordinator's experiment on [issue #738](https://github.com/melian-agent/melian/issues/738) saw two conversations end at that budget.

So `read_diff` takes a list of 1 to 100 paths and returns their diffs in the order named, each in its own untrusted block, under the 2,000-row and 48 KiB bound every lens tool shares. A file joins a call only whole: its title row and every diff row must fit in what the files before it left. The first file named is the exception, and may return in part, as one file did before; the rest of a long diff reads from `startLine`, which a call takes only when it names one file. A file named twice reads once. The call ends with one quoted listing of the paths it did not read, each marked not reached, not in the change, or renamed to its head path, so the next call can ask for them; no head path appears outside a quote. Calls stay inside the tools budget, and the prompt asks the lens to name several files a call.

The argument bound for `read_diff` alone is 64 KiB, where every other lens tool keeps 8 KiB: a hundred paths of about 600 bytes each. Its output limits rise by what many files add, a boundary pair for each file and the listing, which keeps to 16 KiB and each path in it to 1 KiB.

A call records, in its one commit, the rows it delivered of each file it returned: every row of a file that joined whole, and the rows of the first file exactly as they were shown. A file left for the next call records nothing. `DiffReads` and the stored shape do not change.

These rules are the coordinator's answers on [pull request #739](https://github.com/melian-agent/melian/pull/739), not maintainer rulings.

The rules on budgets stand: [lens budgets](2026-10-04-lens-budgets.md), [the design lens's tool budget](2026-11-13-design-lens-tool-budget-400.md) and [budgets that fit a review's requests](2026-11-18-lens-budgets-fit-the-requests-a-review-makes.md) still count every read, `read_diff` included. What changes is how much of the change one call can read. What remains past the budget is a change whose diffs need more calls than the lens has, at about 48 KiB a call, and a single file whose diff needs more calls in parts. By the maintainer's answer "739 dismiss" on 2026-12-07, in the coordinator's session, a lens that read no diff, or not every file's, is still recorded as run.

## What counts as read

A file counts as read only when the lens was returned every row of its diff whole, over any number of calls in any order. A row cut for its length is not delivered whole, so its file is never read. Each call records the rows it delivered in the lens's `melian.lens` document, in the tool's own commit, so a replayed call records them too.

Each changed file has one key: its head path, or its base path when the file was deleted. `read_diff` looks a file up by that key alone, and the record and every reader match that key alone. A caller that names a renamed file's old path is told, in the quoted listing, that it was renamed and to which head path; both paths are the head's to choose, so neither appears outside the quote. Matching either path of a rename made two files one: a change that moves `a.ts` to `b.ts` and adds a new `a.ts` would count the new `a.ts` read when the lens read only `b.ts`. git as Melian runs it, with `--find-renames` and no `-B`, pairs no rename while `a.ts` is still at head, so that case is not reachable today, but the old path of a real rename was: `read_diff("a.ts")` returned `b.ts`'s diff and counted `a.ts` reached. The key is the one the delta review by file content, [issue #732](https://github.com/melian-agent/melian/issues/732), uses. The coordinator chose this rule, not the maintainer.

A file the lens did not read counts as not reached, by the rule a cut prompt already used: the miss-cause report and the parity loop read both the files a quoted prompt carried whole and the files a lens read.

The prompt tells the lens that a file whose diff it has not read counts as not reviewed by it. Nothing yet enforces that. A run that left files unread is recorded as run and stands for reuse, as a run whose quoted prompt was cut does. The delta review's second pull request, [issue #732](https://github.com/melian-agent/melian/issues/732), makes each file a lens did not read whole owed to that lens, and a verdict with owed files does not pass. The maintainer answered "739 no, wait for delta" and then "739 dismiss", both on 2026-12-07 in the coordinator's session: until then a lens that read no diff, or not every file's, including through a cut row or a path past the argument bound, is recorded as run.

A lens that lists no tool, and a decider, still get the diff quoted and cut at the prompt's limit, since they cannot call a tool.

The prober gets neither the list nor the tool. It reads the plan the planner recorded and attacks it, and the planner, which read the change, already chose what to attack.

`diffRead` takes no version of the lens document. It is an optional field no earlier reader wrote, and its absence reads as "no file read through the tool", which leaves a stored run's files counted as its prompt showed them. Pull request [#736](https://github.com/melian-agent/melian/pull/736) took version 2 for its own field, and its migration carries a version-1 document's value unchanged. A reopen test opens a version-1 store main's own code wrote before this change and finds both.

The stored hunk keeps no function-context text after its `@@` range, so `read_diff`'s headers carry the ranges alone. The enclosing functions the prompt quotes give that context.

The enclosing function blocks stay in the prompt. For a lens with tools they follow the file list, since the prompt holds no diff for them to follow; the blocks, their notes and their bounds are otherwise as [the enclosing functions clauses](2026-11-08-restore-enclosing-functions-clauses.md) rule.
