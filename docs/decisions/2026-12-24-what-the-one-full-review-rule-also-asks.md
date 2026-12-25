# What the one-full-review rule also asks

Status: conditions the coordinator adds to a rule the maintainer made. He merged that rule on 2026-12-24, before its second review had posted. Conditions 1 and 3 to 6 narrow the rule. Condition 2 settles two sentences of it that disagreed, and he reads it here.

Amends: [A pull request merges on one full review and a review of each fix](2026-12-24-a-pull-request-merges-on-one-full-review-and-its-fixes.md), what the coordinator checks before it sets the status, how a fix round is run, and when a new full round is needed

Problem: the rule left gaps through which a change could merge unreviewed or lightly reviewed. Two examples:

- A builder commits a fix, merges `main`, commits a second fix, and reviews only what follows the merge. The rule let a range start afresh there, so it could be read as passing the first fix, which nobody reviewed.
- A range round with its head checked out reads policy from the working tree, so triage may run a lens at `quick`. No verifier checks a quick lens's findings, and they show only as advisories. On the first day of the rule, later fix rounds on pull requests [#858](https://github.com/melian-agent/melian/pull/858), [#874](https://github.com/melian-agent/melian/pull/874), [#878](https://github.com/melian-agent/melian/pull/878) and [#892](https://github.com/melian-agent/melian/pull/892) read trust code that way, and nobody noticed until the coordinator asked.

Choice:

1. **A range ends at each merge.** Every commit up to a merge of `main` is in a range that ends at the merge's first parent. The next range starts at the merge.
2. **The merge test is `git show --remerge-diff --format= <merge>`.** Without `--format=` it always prints a header. The rule said that it must print nothing, and also that keeping both sides' lines needs no full round, though that prints. So a merge passes when it prints nothing. It also passes when it prints only a conflict in tests or documents resolved by keeping both sides' lines, or a file a command regenerates, and the coordinator has read it and says so. A conflict in source code needs a full round.
3. **A range that changes code or tests runs every lens at `careful` or deeper.** The builder runs its build with the working directory in a worktree at another commit, so policy comes from a revision, which holds that floor. It lists each lens's level with the round's result, and the coordinator checks them.
4. **A pull request that changes `melian.yaml` or anything under a `.melian/` gets a full round of its final head,** wherever in the pull request it made the change. Its fix rounds would otherwise read its own settings. So does a pull request whose full round ran before `main` changed those settings.
5. **The coordinator reads the statuses again after it sets one.** If a round started in between, it sets `pending` and waits for that round.
6. **A finding a fix round raises is the maintainer's to read or dismiss,** unless a delegation covers it by its own conditions. [The delegation of 2026-12-12](2026-12-12-the-coordinator-reads-a-finding-the-maintainer-ruled-on.md) asks for a round that set the status, and a fix round sets none.

Why: each gap is cheap to close by hand, and none needs new code.

What it costs: a careful range costs more than a quick one, about $7 where a quick one cost $3 or $4. A pull request that changes Melian's settings still pays for a full round at the end.
