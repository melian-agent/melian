# A claim's first report stands unless a stronger verdict follows

Status: agreed by the maintainer on 2026-11-28, in the coordinator's session ("agree to both changes"), for [issue #657](https://github.com/melian-agent/melian/issues/657). Its rule that `different` wins was ruled by the maintainer on 2026-11-28, in the coordinator's session ("A"). Its third rule, which refused a lowering with no evidence at the head before storing the report, was withdrawn by the maintainer on 2026-11-29, in the coordinator's session ("A", given as "agree with all three"), as the section on it below says.

Amends: [2026-10-13-re-scope-held-for-the-compiler.md](2026-10-13-re-scope-held-for-the-compiler.md), its sections "What survives: conflicting reports" and "Goldens", for the conflicting reports
Amends: [2026-11-08-restore-verifier-clauses.md](2026-11-08-restore-verifier-clauses.md), the strongest-verdict rule it restores from the verifier task-scope and conflicting-reports decisions
Amends: [2026-11-08-dismissal-carries-to-restatement.md](2026-11-08-dismissal-carries-to-restatement.md), for which of a claim's reports gives the sameness answer that decides inheritance

Choice:

1. `report_verdict` refuses a second report of a claim unless its verdict is stronger than the stored one. A replay of the stored report is taken. Otherwise the first report stands: its reason, its evidence, its sameness answers and its lowering. A stronger later verdict still replaces the first report, its lowering included, as before. The refusal says which verdict is stored and any lowering it holds.
2. A sameness answer of `different`, from any report of the claim, wins over `same`, so an answer may move from same to different and never back. A later report at an equal or weaker verdict that answers `different` where the stored report did not is taken for that answer alone, and the tool says so; the rest of the first report stands. A stronger report that answers `same` where a stored report answered `different` keeps `different`. The maintainer ruled this on 2026-11-28, in the coordinator's session ("A"), on the round's finding that a first `same` could not be taken back.

The old rule is replaced. Under it, a later report at an equal verdict replaced the stored one whole when it was unlowered, so it could undo a lowering and overwrite the reason. It was written for a second judgement of the claim, and it was being met by placeholders.

The goldens of conflicting reports change with it. Both orders now pair a lowered confirmed report with an unlowered plausible one, which leave the claim lowered either way: the weaker is refused after the stronger, and the stronger replaces the weaker before it. A replay after each report shows a replayed report taken and an equal plain report refused.

## Problem

A verifier sometimes calls `report_verdict` twice for one claim. The second call's reason is often a placeholder. Both calls were answered `recorded verdict for c1`, and the old rule kept the second whole.

Example: on [pull request #597](https://github.com/melian-agent/melian/pull/597), a blind run's verifier judged finding `45b938f80ee1836d`, a P1 from the design lens, with a full reason, and meant to lower it to P2. It gave no evidence locations, so the fence refused the lowering after the report was stored. Its next call, 3 ms later, was `{"verdict":"confirmed","reason":"Duplicate placeholder; see the lowered report."}`. That placeholder became the finding's only reason. Across 44 runs, about 35 standing findings carry a placeholder as their only reason, and 13 of them block.

## Why each part

- The first report is the verifier's judgement. A second call at the same verdict adds no judgement, and keeping the first is the only way its reason survives. A stronger verdict is a changed judgement and still wins, so a verifier that read further and found the claim real can say so.
- `different` wins because a `same` answer carries a human's dismissal to a live finding and takes it out of the blocking set. Under the first rule alone, a verifier that answered `same`, read further and answered `different` could not undo the first answer, and at confirmed nothing could: the finding inherited the dismissal against the verifier's last judgement. Letting `different` win keeps [the dismissal decision](2026-11-08-dismissal-carries-to-restatement.md)'s fail-closed path, where a `different` answer leaves the finding live. A `same` after a `different` still cannot carry the dismissal.
- The verifier still cannot lower by a second call at the same verdict, which [the re-scope decision](2026-10-13-re-scope-held-for-the-compiler.md) required: that call is refused now, where before it lost to the stored unlowered report.

## What this gives up

A verifier that wants to correct its own reason at the same verdict cannot. It can only send a stronger verdict. Nothing is stronger than confirmed, so a confirmed lowering cannot be withdrawn by the verifier: a later confirmed report that holds the claim at the lens's severity is refused, and the claim stays one step down. Under the old rule that later report won, and the claim went back up. The maintainer accepted this cost on 2026-11-28, in the coordinator's session ("A, and read"), since the lowering still needs evidence at the head and passes the fence. A refused report is an error the verifier reads, and a verifier that never sends an accepted report leaves its claim unjudged, so the review reads not reviewed, as it does today for any claim the verifier skips.

A lowering with no evidence at the head is refused as before: the report is stored unlowered, with its verdict, reason, evidence and sameness answers, and the tool says the lowering was refused. Under rule 1 the verifier has one chance at that claim, as [the re-scope decision](2026-10-13-re-scope-held-for-the-compiler.md)'s "What survives: lowering" says. A later report at the same verdict is refused even when it brings the evidence, so only a stronger verdict can lower the claim.

## Withdrawn: refusing a lowering with no head evidence before storing

A third rule, agreed on 2026-11-28, refused such a report in its commit, stored nothing of it but its `different` answers, and failed the call so the verifier could send it again with evidence. Every round after the sameness ruling found a new instance of one defect in it. On [pull request #658](https://github.com/melian-agent/melian/pull/658)'s round at `a3f14d278`, a claim's first report with such a lowering stored nothing, so its `different` answer had no stored report to join. The call said the answer was recorded, and a retry that answered `same` inherited the dismissal. The maintainer withdrew the rule on 2026-11-29, in the coordinator's session ("A", given as "agree with all three"), so that such a report is stored unlowered as before this decision, and the verifier gets no second try at the lowering.
