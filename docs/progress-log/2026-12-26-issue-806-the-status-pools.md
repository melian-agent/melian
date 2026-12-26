# Issue 806: a review on GitHub reads only what is owed, and the status pools every review

For [issue #806](https://github.com/melian-agent/melian/issues/806). [The decision](../decisions/2026-12-26-the-status-pools-what-every-review-recorded.md) holds the rule and why.

- **Built:** `melian status review`, which decides a pull request's status from every record its reviews share. `melian dismiss` and the `melian round` workflow run it. The workflow's round reads only what is owed, unless it is asked for a full review, and its `status` choice runs no review at all.
- **Reused:** `RecordedRound` and the coverage reader decide it. Reading a round with every record of its changeset is one option more.
- **Removed:** the status rules in `scripts/round.mjs` and the workflow, and `scripts/round-trust.mjs`.
- **Left to its own issue:** `melian publish` can still put green over red, [issue #941](https://github.com/melian-agent/melian/issues/941). A dismissal made while a review runs still wastes that review, [issue #942](https://github.com/melian-agent/melian/issues/942).

A fresh reader was given only the promises page and the first plan. [It broke that plan's rule](https://github.com/melian-agent/melian/issues/806#issuecomment-8084115835) six ways, and asked for the one that was built.

## Is a full review beside the first few worth paying for?

The builder recommended none, and the question is with the maintainer. From 11 to 26 December 2026 the workflow ran 209 full reviews on 60 pull requests. The 149 repeat reviews cost $2,308. Of those, 133 counted and could be compared with an earlier one. They raised 112 new findings above advisory in files unchanged since an earlier review, and none of them blocked.

## Tried on real pull requests

On 26 December 2026 the command was asked about five finished pull requests, and set nothing. [#924](https://github.com/melian-agent/melian/pull/924) passed. [#900](https://github.com/melian-agent/melian/pull/900), [#909](https://github.com/melian-agent/melian/pull/909), [#923](https://github.com/melian-agent/melian/pull/923) and [#927](https://github.com/melian-agent/melian/pull/927) each still owed a file. Of 54 reads owed, 38 waited for a check that a fix worked, which [pull request #939](https://github.com/melian-agent/melian/pull/939) builds. The other 16, all on #909, were files a lens never read, though its last full review passed.

## Mutants

[The inventory](2026-12-26-issue-806-the-status-pools-mutants.json) covers `af3f8956a...a58e2e85b`: 244 mutants, 242 killed and 2 equivalent. Each kill ran alone against its named test, and all 56 named tests pass unmutated. One mutant never ends, and its test was ended by a time limit after it was seen to hang alone. A first run left 120 alive. Most needed a test: how rounds combine, records that keep landing, a pull request that moves, and a finding that lands after an owed-only review. Three guards nothing reached are gone.
