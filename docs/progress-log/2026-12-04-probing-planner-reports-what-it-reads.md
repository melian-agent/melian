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
- `d959c4e60` chooses the verifier against the model of each conversation that reported a claim, the planner's, the prober's or both, read from each conversation's reports; a claim's `finder` names each, joined by ", ". `eaa68a354` tests a stored verifier route that lost a model's family, and a level that meters neither conversation. [Their inventory](2026-12-04-issue-497-verifier-choice-mutants.json) claims the 59 mutants of `review.ts` and `plan.ts`: 54 killed by a named test, run alone, 42 at `d959c4e60` and 12 at `eaa68a354`, and 5 equivalent.
- A claim that more than one model reported names them in its `finder` as a list. Joined by ", ", a model ID holding ", " read as two models, and two claims from different models could share a verification key. One model's claim keeps its name as a string, so its key is unchanged. `packages/pipeline/test/probing-level.test.ts` tests it. [Its inventory](2026-12-04-issue-497-finder-list-mutants.json) claims the 3 mutants of `review.ts`: each killed by a named test, run alone at `ebf3a7ae7`.
