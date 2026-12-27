# Issue 949: a worse report asks again

For [issue #949](https://github.com/melian-agent/melian/issues/949), by [the decision](../decisions/2026-12-26-a-dismissal-covers-no-worse-report.md).

`CoverageReader` closes a standing report by a shared dismissal only when the report is no worse than the one whose lines answer it. `Finding.worseThan` in core compares them, and [issue #950](https://github.com/melian-agent/melian/issues/950) will use it for a dismissal kept on one machine.

Three tests failed at [pull request #929](https://github.com/melian-agent/melian/pull/929)'s head: a P0 on the lines of a dismissed P3, the same after an edit elsewhere, and the same in a round with no basis. Each read closed. They pass now. Two older tests held the rule this replaces, and now hold the new one.

## The first reviews

Three reviews read 47fa70bfd: the `melian round` workflow, a round of this branch's own build, and [the review of record](https://github.com/melian-agent/melian/pull/951#issuecomment-8099305004). Codex's was waived until 21:58 UTC that day. The last two found that a severe report the dismissal named raised the bar for a minor one on other lines. The comparison is made with the answering report alone now. The review of record also found that worse planted text in a cut-off review could never be answered. A test failed first for each. The workflow round found two assertions that passed whether or not the dismissal did anything, and they now read what became of the report.

A range round of those fixes found that the exception for planted text also let through a worse finding of another rule, where planted text was only a claim merged into it. The next range round found the same the other way round. So the exception now needs every claim in the report to be planted text, which leaves no mixed case. A test failed first for each.

## The proof

[The inventory](2026-12-26-issue-949-a-worse-report-asks-again-mutants.json) lists the 15 mutants of the changed lines. A named test, run alone after passing unmutated, kills each.
