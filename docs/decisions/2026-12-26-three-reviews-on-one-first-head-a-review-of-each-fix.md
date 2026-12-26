# PROCESS-21. Three reviews on one first head, a review of each fix, then the merge

Each of Melian's own pull requests gets three reviews together, on its first head with a green gate: Codex's adversarial review, a full Melian round and the review of record. Each fix after that gets a Melian round on its own range alone. The final head gets no full round. The coordinator checks that the rounds join up, and sets `melian/review`.

AGENTS.md states the rules. Three reviews before ready has the steps, what the coordinator checks before it sets the status, and when another full round is needed. Ready and queued says who answers a finding. `docs/review-of-record.md` has the review of record. The conditions stay in AGENTS.md for the reason [PROCESS-20](2026-12-26-what-the-coordinator-may-do-for-the-maintainer.md) gives, and this entry adds no reader.

The rule ends when the owed-only round sets the status from records ([issue #806](https://github.com/melian-agent/melian/issues/806)).

Why: Reviews run one after another each saw different code, so about 40 pull requests merged with nothing to compare. A reviewer that copied Melian would judge Melian by itself. A ten-line fix cost a full round or two, so small defects were left for later. [PR #892](https://github.com/melian-agent/melian/pull/892) had six full rounds, for $107. The rule gives up the net a last full round gave, and rests on two agents' reports.

Decided: maintainer, about 2026-11-05 (builders run the reviews, place not recorded), 2026-11-08 (the review of record, place not recorded), 2026-11-27 (cs) (one head), 2026-11-28 (first head only), 2026-12-04 (cs) (what the review of record reads, [PR #692](https://github.com/melian-agent/melian/pull/692)), 2026-12-20 (cs) ("delta interim now") and 2026-12-24 (cs) ("delta merge now, and fast track the rule doc pr"). That a read answers a blocking policy notice is in the merge rule he approved on 2026-12-24, [pull request #899](https://github.com/melian-agent/melian/pull/899). That only his own read does, but for the macOS test list, is his too, 2026-12-26 (cs) ([PROCESS-20](2026-12-26-what-the-coordinator-may-do-for-the-maintainer.md)). The conditions he was not shown, those of the second 2026-12-24 file, the voided review, and those the coordinator added on 2026-12-26 when it gathered them in AGENTS.md, coordinator

State: in use

Serves: none; it says how the team works.
