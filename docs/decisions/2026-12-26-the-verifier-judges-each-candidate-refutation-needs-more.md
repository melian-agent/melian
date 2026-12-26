# LENS-19. The verifier judges each candidate; refutation needs more

A candidate is a finding put to the verifier. Adjudication is the step where Melian's own code turns findings into a verdict. Every candidate from a level with a verifier is judged first: `confirmed`, `plausible` or `refuted`. A correction the verifier writes never changes a finding's severity, location or ID.

- **Refutation.** A defect goes only when all three hold. Every lens's claim about it is refuted, with evidence Melian reads back. No static check or guardrail also reported it. No trust floor holds it ([FINDING-8](2026-12-26-the-trust-floor.md)). A decision model may confirm, and only the language-model verifier refutes.
- **First report stands.** `report_verdict` refuses a second report unless it is stronger. Confirmed beats plausible, and plausible beats refuted. A stronger one replaces the first whole. `different` beats `same` and never goes back. `lower` is `{severity, reason}`, `"none"` or absent. One later report with the same verdict may add a missing choice. A lowering without evidence is stored as not lowered. Each rule is checked in the report's commit, on a replay too.
- **Unjudged.** A report the verifier was sent and left unjudged is asked once more. Then the verifier check fails (`unjudged`), and the review is not reviewed. From version 5 of the verification record, each outcome lists the `members` sent.
- **Advice.** A report from a level with no verifier, such as `quick`, goes to none. It stays capped at advisory, and needs no judgement in this or a later round ([STORAGE-30](2026-12-26-an-earlier-rounds-report-is-judged-once-with-this-rounds-own.md)). The exception is a finding a quick run passed up that the deeper run neither restated nor refuted ([LENS-18](2026-12-26-scrutiny-levels-and-triage.md)). The verifier judges that one. If it does not, the review is not reviewed.
- **Limits.** 300,000 tokens and 60 tool calls a candidate (`verificationBudget`). These are constants. At most eight conversations run at once. The verifier may not call `report_finding`. Any candidate left unfinished, refused, superseded or failed leaves the review not reviewed.

Why: Dropping a real P1 on a small model's refutation is the failure to design against.

Decided: maintainer, all (cs): 2026-11-28 ([issue #657](https://github.com/melian-agent/melian/issues/657), "agree to both changes"), 2026-12-04 ([issue #688](https://github.com/melian-agent/melian/issues/688), design B), 2026-12-12 ([issue #775](https://github.com/melian-agent/melian/issues/775), unjudged), 2026-12-24 ("901 quick stays advice"); `members` coordinator; rest builder or not recorded

Serves: [promise 13, 14, 18, 19](../promises.md).
