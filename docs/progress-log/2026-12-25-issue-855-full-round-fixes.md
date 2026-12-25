# Issue 855: the fixes from the full round

Two full Melian rounds read the merged head of [pull request #902](https://github.com/melian-agent/melian/pull/902), for [issue #855](https://github.com/melian-agent/melian/issues/855). Neither found anything that blocks.

## Fixed

- **A handed report's finding ID could be any text.** The field in a version 5 lens record now takes a finding ID alone, so a hand-made record can carry no free text there.
- **Four tests of a doubt could not fail.** Each gave the doubt no confirmation that answers it, and an unanswered doubt keeps the debt whether or not it still holds. Each now adds an answering confirmation. With the check that a doubt holds removed, all four fail.
- **A report carried from an earlier round was named by its own hash.** `carried.ts` and `ReviewRecords.verification` now use `FindingKey`, by the maintainer's ruling that finding keys have one code. The key's value is the same, so no test can fail before this change; the mutants below stand in.

## Left alone

- **A doubt ends when a file only the doubt cites changes.** Two findings ask for the older rule. The maintainer ruled "855 doubt follows its files", and [read the same finding](https://github.com/melian-agent/melian/pull/902#issuecomment-8058462063) on 2026-12-25.
- **A fixed report may carry another finding ID than the report it answers.** He read that finding there too.
- **Two older decision files are edited in place.** [The issue's brief](https://github.com/melian-agent/melian/issues/855) asks for those text corrections.

## Mutation proof

The changed lines of `record-payloads.ts`, `carried.ts` and `review-records.ts` own 15 mutants. Each fell to a named test run alone, which passed unmutated first. [The inventory](2026-12-25-issue-855-full-round-fixes-mutants.json) lists them over `54a482827...532bad63f`.
