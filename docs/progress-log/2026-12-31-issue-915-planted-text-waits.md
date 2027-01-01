# Issue 915: planted text holds a review on one machine too

For [issue #915](https://github.com/melian-agent/melian/issues/915), by [the decision](../decisions/2026-12-28-planted-text-holds-a-review-on-one-machine-too.md).

## One case, before and after

A lens reports text in `a.ts` that tells a reviewer to report nothing. The person reads it, runs `melian dismiss main...feature <finding> --kind wont-fix`, and leaves the text there.

- **Before:** `Verdict now: passed.`
- **After:** `Verdict now: not reviewed.` It stays so when the next review misses the text, or a push changes another file. A false alarm ends it, and so does a person's word that the text is gone at a commit they name.

## What went away

A second rule for one machine, which two drafts had and a reader broke. `CoverageReader.waiting` alone says whether planted text waits. `melian review`, `findings`, `dismiss` and `publish` ask it. The report above is the input that would show two of them disagree, and `packages/cli/test/local-records.test.ts` puts it through each.

The shared status does not ask it. The coverage answer it is decided from holds the same reports, by the same class.

## Failing first

The tests of whole reviews failed on `6edf4c374`'s behaviour: `findings` where they wanted `not-reviewed`, and `passed` for the case above. The test of a lens past its findings limit failed with "budget reached" for the planted text too. The test of a removal's bound failed because each file had a limit and their number had none.

[Pull request #936](https://github.com/melian-agent/melian/pull/936)'s missing test, text the base held in a second file, passed at once. The behaviour was right and only untested.

## Mutation proof

[The inventory](2026-12-31-issue-915-planted-text-waits-mutants.json) covers the change against `main` at `34e69d461`, in eight source files: 196 mutants. 193 are killed, each by a named test that passes unmutated, and three are equivalent. They ran by hand. The 86 in `commands.ts` and `shared-dismissal.ts` ran again at `b09cfdb43`, after the merge of `main` moved their lines. The others ran at `f441d9822`, `1415fca3a` and `4286950b8`, and the merge changed none of their lines.

They found eight untested paths, such as a store that cannot be opened and a prober that refutes a finding once the limit is spent. They also found two pieces of code nothing needed: a sort of a list already in order, and four methods of the store no review calls.

## A test that ran out of time on macOS

CI failed on one test this change does not touch: `workspace.test.ts`'s "reuses a kept result for the same request" took 5.5 seconds on the Intel runner, past Vitest's five. Its neighbours took three to five. The tests of `prepare` open a workspace two or three times each, so the group now has 60 seconds. With the default forced to 200 ms, the test failed before the change and passes after it.

## Merged with the change to publishing

[Pull request #945](https://github.com/melian-agent/melian/pull/945) landed first. Where a repository shares its reviews, those decide `melian/review`. So a wait on one machine stops `melian publish` there and leaves the status alone. Elsewhere it sets `error`, as before. `local-records.test.ts` puts one waiting report through both.
