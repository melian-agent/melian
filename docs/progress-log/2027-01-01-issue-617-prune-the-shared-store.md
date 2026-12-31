# The shared store drops merged pull requests' records

[Issue #617](https://github.com/melian-agent/melian/issues/617), by [the decision](../decisions/2027-01-01-the-shared-store-keeps-merged-records-for-14-days.md).

- `melian records prune` lists what merged, and was last written to, more than 14 days ago. `--apply` removes it. A daily workflow runs it.
- `melian doctor` says how much `melian/state` holds. A reader asked for removed records names the commit that removed them.
- The rulesets check moved out of the round's workflow into `scripts/state-rulesets.sh`, so two jobs share it. Its test moved with it.
- On the real store, on 31 December 2026 and without `--apply`, it named 67 of 133 pull requests in 58 seconds, as the plan's count said. The branch did not move.
- `2027-01-01-issue-617-prune-the-shared-store-mutants.json` lists the 244 mutants of the six source files that guard durability. 243 are killed, each by a named test run alone, and one is equivalent. The first run left 20 alive, and seven new tests or cases answer 19 of them. Shell and workflow files have no mutants. Their tests run each script.
