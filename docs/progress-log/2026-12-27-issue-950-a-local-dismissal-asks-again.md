# A dismissal kept on one machine asks again for a worse report

[Issue #950](https://github.com/melian-agent/melian/issues/950), stacked on [pull request #951](https://github.com/melian-agent/melian/pull/951).

- `reopenDismissals` opens a dismissed finding again when a later report of it is more severe, by `Finding.worseThan`.
- The tests failed first. In one, a review passed on a P0 because a P2 had been dismissed, and `melian publish` would have posted it.
- The first reviews found two gaps, each fixed with a failing test first. A P0 the verifier had refuted still counted as answered. And planted text was left out of the rule, for a reason that holds for shared dismissals alone.
- The range round of those fixes found that a refuted report the trust floor protects still waits for a person, so it counts as answered, and opens a dismissal when it comes later. A test failed first.
- `2026-12-27-issue-950-a-local-dismissal-asks-again-mutants.json` lists the 29 mutants of the changed source files. 28 are killed, each by a named test run alone, and one is equivalent.
