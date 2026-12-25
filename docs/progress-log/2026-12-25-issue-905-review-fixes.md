# Issue 905: the fixes from the first reviews

Two full Melian rounds and the review of record read [pull request #926](https://github.com/melian-agent/melian/pull/926) at 8da86e688, for [issue #905](https://github.com/melian-agent/melian/issues/905). The rounds found nothing above advisory. The review of record would have blocked on the first point below.

- **A confirmation could name a lost doubt and still close the finding.** A doubt can be lost together with the round that wrote it, and then no round names it. The confirmation that answers it still does. The reader now counts those names too. The new test read `covered` before the fix.
- **A stored round was read without its walkthrough.** `basisRound` in `recorded-round.ts` left it out, so the reader took it for a lost record. `main` already had this from [pull request #898](https://github.com/melian-agent/melian/pull/898): such a round covered nothing. The new test failed because the walkthrough was not among the records asked about.
- **No test held the order of one round's missing records.** The order test now has a round whose two lists are out of order with each other. It fails with the sort removed.
- **The decision said too much.** It said the rows always show the file as owed. A lost record can still hide a finding, as the reader did before this change. The decision now says so, and [issue #930](https://github.com/melian-agent/melian/issues/930) holds the gap.

## Then the round on those fixes

A Melian round read `8da86e688...74b154a29` and raised two findings to acknowledge, 6052da0f131d39dc and c2b6f27a629e9ba2. Both said that `docs/design.md` promised more than the code did. The second showed the harm: a held doubt names the report it is about, and that report can be lost with its round. The doubt then held nothing open, and the finding closed.

That was the second name in a row the rule had left out. So the reader now takes every record a verification's claims name, in every field: the reports, the probing runs, the checking run and the doubts. Four new tests read `covered` before that fix; the one for an answered doubt already passed. One older test named a report that no record held, and now names a real one; its outcome is the same.

The 340 verification records in `melian/state` on 2026-12-25 name 458 records between them, and the store holds every one. So the wider rule blocks nothing there.

The JSON field that names the record doing the naming is now `namedBy`, since a verification can do it as well as a round.

## Mutation proof

The changed lines of `coverage-reader.ts` and `recorded-round.ts` own 41 mutants. Named tests, each run alone, kill 40, and one is equivalent. [The inventory](2026-12-25-issue-905-review-fixes-mutants.json) lists them over `8da86e688...65d0ac194`. Where it and [the first inventory](2026-12-25-issue-905-missing-record-mutants.json) hold the same code, this one stands.
