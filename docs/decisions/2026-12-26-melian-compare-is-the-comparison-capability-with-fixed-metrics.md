# EVAL-1. `melian compare` is the comparison capability, with fixed metrics, miss reasons and golden debt

Other reviewers are compared with Melian through `melian compare`: import, `adjudicate`, `stats`, `backlog` and `export`. Comparisons are stored for each round in the changeset's storage, never in a file an agent writes. The maintainer judges each finding, and an agent may record his judgement. [EVAL-12](2026-12-26-melian-replaces-the-claude-review-of-record-by-score.md) moves the judging to an agent for its own window. `backlog` prints and never writes a file. `export` and `misses` print too, and write a file only where `--out` names one.

`adjudicate` records valid, noise or duplicate (`--of <id>`), and a severity. For a valid miss it also records a reason: `owned-missed`, `no-owner`, `needs-execution` or `out-of-scope`. It says whether a golden is owed, and for which lens. A golden is a stored example change with the findings a reviewer should make.

**The metrics.** Recall counts distinct valid groups, and credits a reviewer only for its own valid report. Precision is valid over valid, noise and duplicate. A group that only other reviewers raised, and whose valid reports all say `out-of-scope`, stays out of Melian's recall.

**Golden debt.** A golden stays owed until it is discharged. `--golden none` discharges it, and is never claimed as a shipped golden. After every third record, a backlog pull request ships at least two owed goldens, or all if fewer. It measures each one's lens live, with three passes.

In a customer's repository, comparisons stay in the maintainer's clone unless exported.

Why: Hand-written records stopped producing goldens or checks. A command that rewrote a tracked file would edit the maintainer's working tree unasked.

Decided: not recorded; restated unchanged by the step 26 audit on 2026-11-08 ([issue #238](https://github.com/melian-agent/melian/issues/238)); that the maintainer judges is `docs/guidelines/evals.md`

Serves: [promise 18, 20](../promises.md).
