# Issue #841: the fixed-finding payoff, built and removed

[Issue #841](https://github.com/melian-agent/melian/issues/841), [pull request #847](https://github.com/melian-agent/melian/pull/847).

Builder agent: the pull request built a way for a fixed finding's file to stop being owed. It went through three forms: a later read that covered the file, then a revert of the cited paths, then a revert that included the finding's own file. The rounds kept finding ways a silent read paid off a true finding, so the maintainer narrowed it to a revert. The last form could never clear a row: a finding's own file back at its base is out of the change, so the round's plan holds no row for it.

The maintainer ruled on 2026-12-20, "847 remove payoff". The pull request now ships no production code. `coverage-reader.ts`, `file-coverage.ts` and `code-hashes.ts` are as on `main`. Four tests in `coverage-reader.test.ts` pin the answer without a payoff: a cited file put back while the finding's own file stays changed keeps the file owed, a moved base keeps it owed, a dismissal of the fixed finding keeps it owed, and a revert of the finding's own file leaves it out of the plan. [The decision of 2026-12-20](../decisions-archive/2026-12-20-a-fixed-finding-stays-owed-until-a-revert.md) replaces the payoff decision this branch had added, and design.md and the identity guideline each gain a sentence saying why.

The earlier work is at commit 8800616ba, the branch's head before the removal, with its mutation inventories and progress entries. A draft of the last form is on the branch `claude/issue-841-own-file-back`. [Issue #855](https://github.com/melian-agent/melian/issues/855) is the way a lens will say a finding is fixed.

No trust or durability code changed, so no mutation proof is owed.
