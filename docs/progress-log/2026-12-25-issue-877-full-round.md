# The full round's findings, fixed

For [issue #877](https://github.com/melian-agent/melian/issues/877), [pull request #898](https://github.com/melian-agent/melian/pull/898). After `main` was merged, two full Melian rounds read f542c4a6f, one from this branch's own build and one from `main`'s. Neither blocked. They raised the same three faults.

- **A range started its history from the wrong commit.** A policy commit must be one the base branch was once at. For a range, the check read the merge base's first parents. When the base had already merged part of the head's line, the merge base was one of the head's own commits, so a commit that weakened the policy passed. The check now starts from the branch the range names.
- **A range read a store over `http://` or `git://`.** Those authenticate no server, so anyone on the network could supply the records a verdict is decided from. A pull request's store was refused already. A range's now is too. The refusal then named only those two, and a round over this fix found that git also fetches over `ftp://` and through a helper such as `http::`. The shared check now lists what it takes instead: https, ssh and a file on this host.
- **A broken lens ended the whole command.** Reading a basis's coverage loads only the lenses of the changed files. Deciding the round loads every lens at that commit, and an error there escaped. It now stops that round alone.

Each has a test that failed first, for the reason reported.

Both rounds also found that first-parent history can hold a commit the branch was never at, after a rebase merge or a fast-forward. Git cannot tell. The coordinator kept the rule, and [the decision](../decisions/2026-12-24-a-basis-policy-is-on-the-base-history.md) now names the limit. [Issue #911](https://github.com/melian-agent/melian/issues/911) tracks closing it.

The tests lens found two notices no test read: a dismissal a push ended, for a round refused at its basis and for one left undecided. Both are now asserted. So are a lens and a standards file that do not load, where only `melian.yaml` was.
