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

[The inventory](2026-12-31-issue-915-planted-text-waits-mutants.json) covers the change against `main` at `075513156`, in eight source files: 269 mutants. 263 are killed, each by a named test that passes unmutated, and six are equivalent. They ran by hand. The 245 in files the fixes below touched ran at `73971dc26` and `0aca394c1`. The others ran at `f441d9822`, `1415fca3a` and `4286950b8`, and no merge changed their lines.

They found eight untested paths, such as a store that cannot be opened and a prober that refutes a finding once the limit is spent. They also found two pieces of code nothing needed: a sort of a list already in order, and four methods of the store no review calls.

## A test that ran out of time on macOS

CI failed on one test this change does not touch: `workspace.test.ts`'s "reuses a kept result for the same request" took 5.5 seconds on the Intel runner, past Vitest's five. Its neighbours took three to five. The tests of `prepare` open a workspace two or three times each, so the group now has 60 seconds. With the default forced to 200 ms, the test failed before the change and passes after it.

## Merged with the change to publishing

[Pull request #945](https://github.com/melian-agent/melian/pull/945) landed first. Where a repository shares its reviews, those decide `melian/review`. So a wait on one machine stops `melian publish` there and leaves the status alone. Elsewhere it sets `error`, as before. `local-records.test.ts` puts one waiting report through both.

## What the first four reviews found

All four read `c644befd9`. One root lay under most of it: this machine's records can be incomplete. Each fix's test failed on that head first.

- **A review killed half way left a wait nobody could answer** once the author had pushed. The review of record killed a real one to show it. Only a report a round names waits here now.
- **A shared store that failed lost this machine its own report.** It is written here first, and a verdict stands in for what its records lack.
- **A lens could report more than one record holds.** 64 findings is the most of any kind, and the last place is kept for planted text.
- **A report that landed while a review was published was missed.** `melian publish` asks again once it has posted.
- **One file near 64 MiB ran the look for removed text out of memory.** One file is at most 16 MiB.
- **Three tests of a missed report never missed it.** A second review of one version attaches to the first's lens run, whatever `--cold --rerun` says. They now delete the stored review and keep the records, and the behaviour was right.

Running the mutants found one test of [pull request #945](https://github.com/melian-agent/melian/pull/945)'s that published planted text from a verdict no records matched. Such a verdict waits now, so the test sets this machine's wait aside and goes on testing the shared one.
