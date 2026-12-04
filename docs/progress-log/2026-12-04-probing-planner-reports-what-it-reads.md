# A probing planner reports what it reads

The first of three pull requests for [issue #497](https://github.com/melian-agent/melian/issues/497), which end with one trust lens. [The decision](../decisions/2026-12-04-a-probing-planner-reports-what-it-reads.md) records the maintainer's rulings of 2026-12-04 and the coordinator's correction of the carried-finding rule.

- `report_finding` takes a planner's finding with no probe, and still refuses a planner's refutation (`packages/pipeline/src/lens-tools.ts`).
- `plannerRole` tells the planner to record its plan before it reads deeply and to report what it finds by reading (`packages/pipeline/src/probing.ts`). The planner is asked for suspicions at a level that verifies; the prober never is (`packages/core/src/lens.ts`).
- The probing outcome gains optional `unprobed` and `unplanned`, with no version bump. A planner whose budget ends before any plan leaves the lens `ran` with a note, under `--require-probes` too. The lens's note counts findings that rest on no probe (`packages/pipeline/src/review.ts`).
- A carried finding is still replaced only by the prober's restatement; the planner's report of it counts as its own, one finding at the stricter severity when both name one defect at one site.
- The captured-request goldens `trust-boundary-probing-turns.txt` and `trust-boundary-probing-wording.json` change with the planner's wording. `fixtures/probing-v10` is a store main's own code wrote at `b8931fe7`, and `probing-v10-reopen.test.ts` reopens it.

`lens-tools.ts`, `probing.ts` and `review.ts` guard trust. [The inventory](2026-12-04-issue-497-planner-reads-mutants.json) claims each of their 52 mutants: 47 killed by a named test, run alone, and 5 equivalent with a reason.

A fix pass after the first reviewed head, `a360500f4`:

- `a168eb34d` tests the count of findings with no probe on a mixed run.
- `59ad8fc0b` fails the lens when a planner reminded with budget left still records no plan, though its budget ends during the reminder, as the decision's item 6 says. `probe` reads whether the reminder was submitted. [Its inventory](2026-12-04-issue-497-planner-reminder-mutants.json) claims its 11 mutants: 9 killed by a named test, run alone at `59ad8fc0b`, and 2 equivalent.
- `c6e539dfb` keeps the planner's report when the prober first reports its finding ID no stricter, attaches the probe, and says so in the reply; a stricter first report replaces it. `0f0079795` tests that a prober's correction of its own report still replaces it. [Their inventory](2026-12-04-issue-497-prober-restates-mutants.json) claims the 37 mutants of `lens-tools.ts`: 36 killed by a named test, run alone at `0f0079795`, and 1 equivalent.
- The prober's conversation records, in its lens document's `spend.found`, whether its report of each ID kept the planner's or replaced it. A crash after the report's commit replayed it as a correction and overwrote the planner's P1 with the prober's P2, and a second report no stricter did the same. `packages/pipeline/test/probing-crash.test.ts` reopens after a real kill and reads the stored severity and scenario; `probing-level.test.ts` tests the second report; `probing-v10-reopen.test.ts` reads main's lens document without the field.
- An escalation's restatements read the IDs a conversation found, not every ID it reported. A prober's refutation of a carried finding the planner also reported read as a restatement. `probing-level.test.ts` tests it.
  [Its inventory](2026-12-04-issue-497-found-record-mutants.json) claims the 16 mutants of `lens-tools.ts` from the commit that adds `found`: 15 killed by a named test, run alone at `70c215e2b`, and 1 equivalent.
- [The inventory](2026-12-04-issue-497-refutation-readers-mutants.json) for the commit that reads `found`, `a2f64b432`, claims the 3 mutants of `review.ts` at the restatement check that this pull request keeps: 1 killed by a named test, run alone at `a2f64b432`; 1 killed by a new test, `reads the restatements of an escalated level whose prober called no tool`, which reads a lens document with no `spend`; and 1 equivalent. Its three mutants of the finder lookup left with the per-claim finder, below.
- `probing-level.test.ts` tests that the lens's line counts the planner's finding as resting on no probe after an empty plan, and after a budget that ended before any plan. Each test fails with its branch's count removed from `probingNote`, run alone.

A fix pass after the round on `ab255d614`:

- The reply to a prober's report that leaves the planner's standing names a probe only when the report carries one. A prober's injection attempt, which needs no probe, read "probe undefined is attached to it". `probing-level.test.ts` tests it.
- When the planner and the prober report one finding ID, the report that shows the change caused the defect stands over one that predates it, whatever their severities; between two that agree, the stricter, and the planner's on a tie. Choosing by severity alone dropped a prober's proof that the change affected a planner's pre-existing finding, so the finding resolved as advisory. The reply names the cause of the report that stands. `probing-level.test.ts` tests each pairing.

The pass's mutants, enumerated over `ab255d614...1782b814a` are in [`2026-12-04-issue-497-round-three-mutants.json`](2026-12-04-issue-497-round-three-mutants.json), which now holds only `lens-tools.ts`'s, since its `review.ts` and `plan.ts` rows left with the per-claim finder, below: 29 owe a claim, 28 killed by a named test and 1 equivalent, the `evidence = []` default that `findingFromCall` never leaves unset. Each ran alone against its named test at `1782b814a`, after that test passed unmutated there.

A pass on the coordinator's direction of 2026-12-04:

- Commits `d959c4e60`, `eaa68a354`, `ebf3a7ae7`, `f465e527d`, `205a59e2a` and `1f49abbce` had chosen the verifier against the model of each conversation that reported a claim, and changed the doctor's notice to match. Each round found a new defect in that choice, so the coordinator chose to take it out. This pass returns `candidatesFor`, `verifierRoute`, the claim's `finder` and the notice to `main`'s, and removes their tests and inventories; `main`'s four tests of the verifier's choice pass unchanged. A finding the planner makes by reading is verified against the prober's model, so the planner's own family may judge it. [Issue #703](https://github.com/melian-agent/melian/issues/703) is its fix.
