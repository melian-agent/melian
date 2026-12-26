# STORAGE-30. An earlier round's report is judged once, with this round's own

**Carried.** A lens's finding from an earlier round may still stand with no judgement that applies. It is then a carried candidate, and this round's verifier judges it even when no file is owed. It joins this round's candidate for the same defect. There is one verifier and one verdict for every text, with each earlier text quoted and marked as earlier. The claim's `from` names every one, and the finding is refuted only when every text is wrong. The verifier is told the strictest severity, and a lowering applies only to a report at that severity. The verdict rests on every file any of the reports cites. A dismissal only this host holds hides no earlier report.

**Advice.** A report from a level with no verifier is `advice`: not open, and no candidate. [LENS-19](2026-12-26-the-verifier-judges-each-candidate-refutation-needs-more.md) has the one exception, which "Escalation" below reads from the records.

- The present policy's `verify` setting decides, not the level's name or the setting the run had. A level the policy no longer has goes by its name, `quick` being advice. A verifier on either variant is enough.
- A verifier judging another report of the finding sees the advice too. Closing that report leaves the advice standing.
- Advice leaves no debt when a file it cites changes, though a change to its own file owes that file. It never ends the debt a deeper report left.
- An injection attempt keeps its floor, its void and its debt. Another report of the same attempt as advice ends that debt. It never answers the report ([STORAGE-27](2026-12-26-delta-review-is-coverage-by-file-content-computed-from-records.md)).

**Escalation.** Of a quick run that escalated, the reader counts only the findings its record lists as `kept`, once a round names the deeper run's record beside it. A quick run that its level's ceiling stopped stays advice. An injection still voids.

Why: A finding an earlier verifier failed to judge still stood with no verdict. A later round would have paid for a verifier over advice the first had passed.

Decided: maintainer 2026-12-24 (cs), "901 quick stays advice"; that it follows `verify`, and that advice leaves no debt, coordinator; rest builder

State: built; no command passes carried reports until [issue #861](https://github.com/melian-agent/melian/issues/861)

Serves: [promise 3, 7, 13](../promises.md).
