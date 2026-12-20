# [Issue #860](https://github.com/melian-agent/melian/issues/860): the mutation proof

[Issue #860](https://github.com/melian-agent/melian/issues/860), on [pull request #871](https://github.com/melian-agent/melian/pull/871).

[The inventory](2026-12-20-issue-860-mutants.json) lists the 429 mutants of `5a4d5d5...e17e0f5`, the pull request's range over its base, [pull request #857](https://github.com/melian-agent/melian/pull/857). Eleven files guard trust or durability, and their 356 generated mutants owe a claim: 321 are killed by a named test, 20 needed a new test, and 15 are equivalent, each with its reason.

A scratch runner applied each of the 356 at 8c51288. For each, it found a failing test among the mutated package's tests, then ran that test alone, unmutated and mutated. It recorded 321 kills and 33 survivors; two more failed only beside other tests. The source of those files has not changed since, except one `export`, which moved one block's columns; its claim carries across by its line.

The 20 new tests target survivors, and each fails under its mutant at e17e0f5, run alone:

- `readAt`'s commit spelling, ancestry, stray-file and disposed-changeset guards. These answer three findings that [pull request #874](https://github.com/melian-agent/melian/pull/874)'s reviews raised, two vacuous tests and a missing one.
- A version 6 claim that cites no file.
- Probing runs listed out of order.
- A lens that ran beside another lens skipped as covered.
- A store failure that is not off the history.
- A working tree's policy given to `filePolicies`.
- `sameRecords` over lists out of order. The relay's tests killed this mutant only when the store's cached order happened to differ, so `sameRecords` is now exported and tested directly.
