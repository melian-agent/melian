# A lens reads the diff by tool

Status: the maintainer said "files go" on 2026-12-07, in the coordinator's session, after the experiment [issue #738](https://github.com/melian-agent/melian/issues/738) records. The coordinator approved the builder's plan for it on the issue; the rules below on what counts as read are the coordinator's answers, not maintainer rulings.

## Problem

A lens's opening prompt quoted every changed line, up to 200 KB. A larger change was cut, and the lens was told to read the rest with `read_file`, which returns the head's text and no diff. So a lens read a large change one way and a small one another, and Melian could say only which files' diffs the prompt carried whole, not which a lens read. The planned delta review by file content, [issue #723](https://github.com/melian-agent/melian/issues/723), needs the second.

## Choice

A lens that lists any tool, and the planner of a probing level, get a prompt that lists each changed file with its status and its count of added and removed lines, and quotes no hunk. They read each file's diff with `read_diff`, which takes a file by its key, the path the list gives it, or that path as the list prints it, and refuses any other. It returns up to the row and byte bounds every lens tool shares, quoted as untrusted, and a longer diff in parts from `startLine`.

A file counts as read only when the lens was returned every row of its diff whole, over any number of calls in any order. A row cut for its length is not delivered whole, so its file is never read. Each call records the rows it delivered in the lens's `melian.lens` document, in the tool's own commit, so a replayed call records them too.

Each changed file has one key: its head path, or its base path when the file was deleted. `read_diff` looks a file up by that key alone, and the record and every reader match that key alone. A caller that names a renamed file's old path is told the change does not hold it and where it was renamed to. Matching either path of a rename made two files one: a change that moves `a.ts` to `b.ts` and adds a new `a.ts` would count the new `a.ts` read when the lens read only `b.ts`. git as Melian runs it, with `--find-renames` and no `-B`, pairs no rename while `a.ts` is still at head, so that case is not reachable today, but the old path of a real rename was: `read_diff("a.ts")` returned `b.ts`'s diff and counted `a.ts` reached. The key is the one the delta review by file content, [issue #732](https://github.com/melian-agent/melian/issues/732), uses. The coordinator chose this rule, not the maintainer.

A file the lens did not read counts as not reached, by the rule a cut prompt already used: the miss-cause report and the parity loop read both the files a quoted prompt carried whole and the files a lens read.

The prompt tells the lens that a file whose diff it has not read counts as not reviewed by it. Nothing yet enforces that. A run that left files unread is recorded as run and stands for reuse, as a run whose quoted prompt was cut does. The delta review's second pull request, [issue #732](https://github.com/melian-agent/melian/issues/732), makes each file a lens did not read whole owed to that lens, and a verdict with owed files does not pass. Whether a lens that read none of its files counts as not run in the meantime is with the maintainer.

A lens that lists no tool, and a decider, still get the diff quoted and cut at the prompt's limit, since they cannot call a tool.

The prober gets neither the list nor the tool. It reads the plan the planner recorded and attacks it, and the planner, which read the change, already chose what to attack.

`diffRead` takes no version of the lens document. It is an optional field no earlier reader wrote, and its absence reads as "no file read through the tool", which leaves a stored run's files counted as its prompt showed them. Pull request [#736](https://github.com/melian-agent/melian/pull/736) took version 2 for its own field, and its migration carries a version-1 document's value unchanged. A reopen test opens a version-1 store main's own code wrote before this change and finds both.

The stored hunk keeps no function-context text after its `@@` range, so `read_diff`'s headers carry the ranges alone. The enclosing functions the prompt quotes give that context.
