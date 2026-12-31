# The shared store drops merged pull requests' records

[Issue #617](https://github.com/melian-agent/melian/issues/617), by [the decision](../decisions/2027-01-01-the-shared-store-keeps-merged-records-for-14-days.md).

- `melian records prune` lists what merged, and was last written to, more than 14 days ago. `--apply` removes it. A daily workflow runs it.
- `melian doctor` says how much `melian/state` holds. A reader asked for removed records names the commit that removed them.
- The rulesets check moved out of the round's workflow into `scripts/state-rulesets.sh`, so two jobs share it. Its test moved with it.
- On the real store, on 31 December 2026 and without `--apply`, it named 67 of 133 pull requests in 58 seconds, as the plan's count said. The branch did not move.
- The first reviews of [pull request #992](https://github.com/melian-agent/melian/pull/992) found five things, each fixed with a failing test first where code changed. Records removed and written back would have gone again at once, so the job asks git when a folder last changed. A failed fetch read as a full store. `coverage` and `dismiss` did not say archived. `melian doctor` named a workflow a repository may not have. The design still said 30 days.
- The Melian round on the same head added these, each with a failing test first where code changed. A merge date that was no time, such as `0`, read as long ago. A stray outside every folder left the job green. `--check` was taken and ignored. An error from GitHub was quoted in a public log. Three tests missed a case.
- A full round of the branch's own build then found that `retire` compared a tree ID alone, so a folder removed and written back the same in between still went. It now checks the last change itself. It also found that `Date` moves 31 November into December, that a host's `log.showSignature` could spoil a date, and that prune took options it ignores. Each has a test that failed first.
- `2027-01-01-issue-617-prune-the-shared-store-mutants.json` lists the 302 mutants of the source files that guard durability or answer from the store. 298 are killed, each by a named test run alone, and four are equivalent. Shell and workflow files have no mutants. Their tests run each script.
