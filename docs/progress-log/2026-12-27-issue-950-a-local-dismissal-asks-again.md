# A dismissal kept on one machine asks again for a worse report

[Issue #950](https://github.com/melian-agent/melian/issues/950), stacked on [pull request #951](https://github.com/melian-agent/melian/pull/951).

- `reopenDismissals` opens a dismissed finding again when a later report of it is more severe, by `Finding.worseThan`.
- The exception for planted text moved from the coverage reader into `Finding.worseThan`, so both places share it.
- Four tests failed first. In one, a review passed on a P0 because a P2 had been dismissed, and `melian publish` would have posted it.
- `2026-12-27-issue-950-a-local-dismissal-asks-again-mutants.json` lists the 23 mutants of the four source files. 22 are killed, each by a named test run alone, and one is equivalent.
