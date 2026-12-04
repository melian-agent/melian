# A probing planner reports what it reads

Amends: [A trust-boundary level that runs probes](2026-11-07-trust-boundary-level-that-probes.md), item 1's "no finding but an injection attempt" and "the lens fails if it still records none"
Amends: [A trust-boundary level that runs probes](2026-11-07-trust-boundary-level-that-probes.md), "its report at a carried finding's site restates nothing, since the planner reports no finding but an injection attempt"
Amends: [A budget's end counts the lens, with a note](2026-11-29-a-budget-end-counts-with-a-note.md), a planner whose budget ends before it records a plan
Amends: [A round probes in its own job, behind a containment check](2026-11-16-round-job-probes-behind-containment.md), what `--require-probes` does with a level whose planner recorded no plan before its budget ended

Status: ruled by the maintainer, 2026-12-04, in the coordinator's session; the rulings and the measurement behind them are in [this comment](https://github.com/melian-agent/melian/issues/497#issuecomment-7403779651) on [issue #497](https://github.com/melian-agent/melian/issues/497). The first of three pull requests that end with one trust lens.

## Problem

A level that probes runs a planner, which reads the change and records a plan of attacks, and a prober, which runs a small program for each. The planner could report nothing but an injection attempt, and the prober only a finding a failing probe backs. A defect no probe can reach was lost, and the level still counted as run.

Example: a pull request changes `.github/workflows/melian-round.yml` so a login reaches a step that runs head code. No probe can run a workflow, so the prober skips the attack and the review passes. In ten stored reviews, the reading lens reported 23 distinct findings; the planner had planned an attack for 18 of them, and the prober skipped 4 of those. So Melian runs two trust lenses, one that reads and one that probes, to get both.

## Decision

1. **The planner reports what it finds by reading.** `report_finding` takes a planner's finding with no probe, and its instructions say to report each defect it finds by reading, whether or not it also plans an attack on it. It is asked for suspicions as a reading lens is, at a level whose findings a verifier judges. The verifier judges its finding as a reading claim, as it does any claim with no probe.
2. **The planner still refutes nothing.** Only a prober's probe that passed refutes a finding. The prober still reports only what a failing probe backs, apart from an injection attempt at the injection severity.
3. **One ID, one finding.** When the prober reports the planner's finding ID with a failing probe, the probe attaches to that finding, and the review holds one finding. The planner and the prober share one source, so the prober's first report of the ID would replace the planner's: a planner's P1 became the prober's P2, and its failure scenario was lost. So a first report no stricter than the planner's leaves the planner's report standing, and only the probe attaches; a stricter one replaces it, and a prober's correction of its own report replaces that, as before. The coordinator chose this on 2026-12-04, in this pull request's session, over keeping two claims under one ID, which would change the findings document's shape.
4. **A carried finding stays as reported.** When a quick run escalates to a level that probes, a finding it carried is replaced only by the prober's restatement, or refuted only by the prober's passing probe. The planner's report at the same site counts as its own finding. When the two describe one defect at one site they share one ID, so the review holds one finding, reported by both runs, at the stricter severity. A planner can therefore never lower a carried finding by reporting it again lower. The issue's brief said a planner's restatement "now counts"; the coordinator corrected that on 2026-12-04, in this pull request's session, to this reading, since a restatement that replaced the carried finding would change what blocks, which the maintainer did not rule.
5. **The line counts what no probe backs.** The lens's record ends `; N of its findings rests on no probe` when the run reported findings no probe backs.
6. **A planner whose budget ends before a plan counts as run.** The planner records its plan with `record_plan` before it reads deeply, and may record it again as it learns more, so a budget that ends while it reads still leaves the prober a plan. A planner whose budget ends before any plan leaves the lens `ran`, stopped short, with the note "its planner recorded no attack plan before its budget ended, so nothing was probed". Its findings by reading count. A planner that finishes with budget left and no plan is still reminded once, and fails the lens if it still records none, even when its budget ends during the reminder. A budget ends on the call past its limit, so a planner that finishes at its limit is owed the reminder. An empty plan still reads "its planner found no attack to probe", so the two are told apart.
7. **`--require-probes` passes a no-plan budget end.** Under `--require-probes`, a level whose planner's budget ended before any plan records `ran`, stopped short, with the note above, and names no probe gap. The flag fails a level that could not probe, or whose probes could not run or showed nothing; here no probe was asked for. The nine probe-gap causes are unchanged.

The probing outcome gains two optional fields, `unprobed` and `unplanned`, with no version bump: an outcome stored before this change has neither and reads as a plan recorded with every finding on a probe, which is what that code allowed. A store main's own code wrote at version 10 of the lens task reopens under a test.

## What it gives up

- Every lens run is asked again once. The lens request key holds `code`, the hash of the review code, which this change moves, and a probing run's key holds the planner's new wording.
- A planner that reads more spends more of the level's shared findings budget before the prober starts.
- When the planner and the prober report one defect at different severities or with different failure scenarios, the verifier judges only the stricter report, or the planner's on a tie. The other's scenario is not judged.
- Not in this decision: removing `trust-boundary-probes` from Melian's own configuration, the goldens that name it, and the prober's model. The trust floor is unchanged; it holds by lens name.
