# [Issue 437](https://github.com/melian-agent/melian/issues/437) part 2: verification on an unidentified install

The own-build round on [pull request #667](https://github.com/melian-agent/melian/pull/667), at 4983b7fa5, blocked on a verification that attached on its key alone. On an install Melian cannot identify, the key holds a partial digest that another install can share, so a repeat review attached to that install's task, live or finished. Triage and the walkthrough already asked again there.

The attach in `startVerification`'s commit now requires an identified install. Two tests, one against a finished task and one against a live task, failed at the head with the second call returning the first task, and pass after the fix. The read before the commit, which only decides whether to unlock first, keeps no guard of its own: with one, no test could tell it apart, since the commit then unlocks and runs again.

Resuming such a task after a reopen is a separate question, which the coordinator has taken to the maintainer.

[The inventory](2026-11-29-issue-437-2-unidentified-verification-mutants.json) lists the fix commit's 7 generated mutants. Each is killed by a named test, run alone after it passed unmutated, as [the runs](2026-11-29-issue-437-2-unidentified-verification-mutant-runs.json) record.
