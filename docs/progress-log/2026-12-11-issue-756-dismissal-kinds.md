`melian dismiss` now asks why a finding does not stand: `--kind` takes `false-positive`, `wont-fix` or `mitigated-elsewhere`, and `--mitigated-by` names the files that mitigate it. A dismissal record of payload version 2 states the kind, those files, and the tree entries of every file the finding cites and of each mitigating file, and supersedes only a dismissal of the same finding with equal cited entries. It is the first of [issue #732](https://github.com/melian-agent/melian/issues/732)'s pull requests, for [issue #756](https://github.com/melian-agent/melian/issues/756), by [the decision that delta review is computed from records](../decisions/2026-12-11-delta-review-computed-from-records.md). The findings document moves to version 15.

The pull request first also withdrew a dismissal, with `melian dismiss --withdraw`. That command decided from this machine's history of the finding, and its two review rounds each found another case where that history and the shared records disagree. The coordinator took it out of this pull request; [issue #760](https://github.com/melian-agent/melian/issues/760) brings it back, deciding from the record set. The removed work is at df6b7b875.

Round 3 raised twelve findings to acknowledge. Two fixes and two tests came from them, each test failing first:

- A dismissal's reply key, `dismissalVersion`, now covers the kind and mitigating paths, so a GitHub thread is answered again when only those change. A dismissal with no kind keeps the key main gave it (f489f8a05).
- A dismissal with no kind supersedes only another with no kind, so it cannot end a version 2 dismissal made at another state (0e572c96f).
- The decision says it amends the dismissal decision's command, and how an old invocation fails (988d71d27).
- A kinded dismissal's record holds the entries of every file its finding cites (05ebd5c5f). A link lapses when only the mitigating files or an entry change (33335afb5).

Three findings about the local lifecycle are left to the reader's pull request, as cases on [issue #757](https://github.com/melian-agent/melian/issues/757#issuecomment-7619606220). One about non-UTF-8 names joins [issue #755](https://github.com/melian-agent/melian/issues/755#issuecomment-7619606660).
