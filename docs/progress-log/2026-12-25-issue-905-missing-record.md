# Issues 905 and 930: a missing record stops every review

[Pull request #926](https://github.com/melian-agent/melian/pull/926) closes [issue #905](https://github.com/melian-agent/melian/issues/905), a lost doubt about a fix, and [issue #930](https://github.com/melian-agent/melian/issues/930), a lost finding. [The decision](../decisions/2026-12-25-a-missing-record-stops-every-review.md) sets out the one rule that covers both.

## How the rule got here

It began narrower, and each review of it found a gap.

| Commit | The rule then | What a review found |
| --- | --- | --- |
| a4a3b0053 | A record a round names is missing, so no fix check counts | A later confirmation can name a doubt lost with its round (the review of record's R1) |
| 00c2bcf02 | The same, and a doubt a confirmation answers | A held doubt can name a report lost with its round (c2b6f27a629e9ba2) |
| 65d0ac194 | The same, and every record a verification's claims name | An account names records too (df15ef65b909d47e) |
| b36e947c6 | Any record another names is missing, so no review counts | |

The last step does two things. `recordsNamed`, in core, holds the fields that name a record, and a test walks every payload schema and fails when a field has no rule. And the rule stops every review, not fix checks alone, so it also covers a lost finding. The coordinator proposed that, from the shape of [pull request #917](https://github.com/melian-agent/melian/pull/917).

## Failing tests first

With the rule taken out of the reader's rows, 12 of the suite's 16 tests fail. The four that pass hold what must not change: a store with every record, another changeset's lost record, the order of the list, and a record that cannot be read. The two cases of [issue #905](https://github.com/melian-agent/melian/issues/905) also failed at 279304976, before any of this.

Seven older tests named a record ID that nothing held. They now name a real record, and expect what they did. Three tests of a round that lacks a record now expect the new reason beside the old ones.

## Also fixed

A round read at its basis was read without its walkthrough, so the reader took that for a lost record. `main` had this from [pull request #898](https://github.com/melian-agent/melian/pull/898): such a round covered nothing. The test failed because the walkthrough was not among the records asked about.

## A correction

[The last entry for issue #855](2026-12-25-issue-855-full-round-fixes.md) says the maintainer had already read the finding that a fixed report may carry another finding ID. He had read a milder form of it. The one in the full round added a planted answer, and he [read that one](https://github.com/melian-agent/melian/pull/902#issuecomment-8072489255) later the same day.

## Mutation proof

The changed lines of `coverage-reader.ts`, `recorded-round.ts` and `record-payloads.ts` own 87 mutants. Named tests, each run alone after passing unmutated, kill 86, and 1 is equivalent. [The inventory](2026-12-25-issue-905-missing-record-mutants.json) lists them over `origin/main...b36e947c6`, with `origin/main` at e1c87e20b.
