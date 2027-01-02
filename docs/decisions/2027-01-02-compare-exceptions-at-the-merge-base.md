# Compare exceptions at the merge base

Amends: [The gate checks where TSDoc is allowed](2026-12-27-the-gate-checks-where-tsdoc-is-allowed.md), the copy of the list used to check additions.

For TSDoc and unreadable inventories, main's copy means the copy at the merge base of `origin/main` and `HEAD`. Read listed inventories there too. Fail if Git cannot find that commit.

When main removes an exception, a branch that kept its list untouched used to [fail the gate](https://github.com/melian-agent/melian/issues/1042). The merge base charges each branch only for what it adds. A merge that restores the entry still fails.
