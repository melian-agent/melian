# Draft: Melian replaces the review of record by score

Builder agent: a draft [decision](../decisions/2026-12-05-melian-replaces-the-review-of-record-by-score.md) for the maintainer's ruling. On 2026-12-05, in the coordinator's session, he proposed replacing conditions 1 and 2 of [the retirement rule](../decisions/2026-12-04-when-melian-replaces-the-review-of-record.md), which measure overlap with the other reviewers, with a score weighted on adjudicated severity, and asked for a draft. The weights, penalties, style-breach rule and three conditions are the coordinator's proposal; he has not ruled on the wording or numbers. `AGENTS.md` and `docs/review-of-record.md` state neither condition and did not change. The fix pass below amended `docs/guidelines/evals.md` and `docs/design.md`, which state the 0.75 bar and the adjudicator, to point at the draft. The pull request is documentation only, and guards no trust or durability code.

Builder agent: a fix pass on the first reviewed head, 5925ee6ce, answered nine review findings in seven commits: the shadow rule's bar amended for the Claude review of record, sampling for progress reports only, one run per pull request, adjudication by an agent named as a change, a transition clause, neutral blinding, and a window floor at pull request #659. The wording and the numbers still await the maintainer's ruling.

Builder agent: a round on 4105fb96b found that the score credits Melian for findings it makes whether or not the review of record runs, and that this entry wrongly said the evals guideline was unchanged. The draft gains a fourth condition, that Melian misses no true P0 or P1 the review of record raised, and this entry is corrected.

Builder agent: a round on ff0d6da95 found that the draft left Codex's retirement bar unclear and dropped the out-of-scope outcome. The draft now retires Codex's review against Codex's own findings, and scores an out-of-scope finding at zero for every reviewer.

Builder agent: a round on 71afc9208 found that the draft contradicted the 2026-12-04 decision's "No precision bar" clause, named no adjudicator, and priced Melian's noise by labels the measured build prints. The draft now replaces that clause, names an independent adjudicator with the maintainer deciding every finding rated P1 or worse, and fixes the noise price on a pull request that changes how Melian reviews.

Builder agent: a round on 80243e454 found two limits: the two agents read text a pull request's author controls, and a build that changes how Melian reviews earns credit for what it prints itself. Both are recorded in the draft as known limits, with their remedies, for the maintainer's ruling; neither is patched.

Builder agent: the maintainer ruled on 2026-12-06, in the coordinator's session, "716 rule as written". The decision's status, its two Amends lines, the design and the evals guideline now state the rule as ruled, in force for the Claude review of record once the severity scale is settled.
