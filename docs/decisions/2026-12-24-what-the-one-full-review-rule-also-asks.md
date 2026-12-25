# What the one-full-review rule also asks

Status: conditions the coordinator adds to a rule the maintainer made. He merged that rule on 2026-12-24, before its second review had posted. Each condition here answers a finding of that review, and each only narrows the rule.

Amends: [A pull request merges on one full review and a review of each fix](2026-12-24-a-pull-request-merges-on-one-full-review-and-its-fixes.md), what the coordinator checks before it sets the status, and when a new full round is needed

Problem: the rule left five gaps through which a change could merge unreviewed, or a finding unread. Example: a builder commits a fix, merges `main`, commits a second fix, and reviews only what follows the merge. The rule let a range start afresh at the merge, so it could be read as passing the first fix, which nobody reviewed.

Choice:

1. **A range ends at each merge.** Every commit up to a merge of `main` is in a range that ends at the merge's first parent. The next range starts at the merge.
2. **The merge test is `git show --remerge-diff --format= <merge>`.** Without `--format=` it always prints a header. When it prints a conflict resolved by keeping lines from both sides, or a regenerated file, the coordinator reads it and says so. Anything else it prints needs a full round.
3. **A pull request that changes `melian.yaml` or anything under a `.melian/` gets a full round of its final head,** wherever in the pull request it made the change. Its fix rounds would otherwise read its own settings. So does a pull request whose full round ran before `main` changed those settings.
4. **The coordinator reads the statuses again after it sets one.** If a round started in between, it sets `pending` and waits for that round.
5. **A finding a fix round raises is the maintainer's to read or dismiss,** unless a delegation covers it by its own conditions. [The delegation of 2026-12-12](2026-12-12-the-coordinator-reads-a-finding-the-maintainer-ruled-on.md) asks for a round that set the status, and a fix round sets none.

Why: each gap is cheap to close by hand, and none needs new code.

What it costs: a pull request that changes Melian's settings still pays for a full round at the end.
