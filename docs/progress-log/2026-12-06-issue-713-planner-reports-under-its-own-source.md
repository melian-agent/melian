# Issue 713, second pull request: a probing planner reports under its own source

Builder agent: the second of [issue #713](https://github.com/melian-agent/melian/issues/713)'s two pull requests, after [pull request #714](https://github.com/melian-agent/melian/pull/714). A probing run's planner now reports under `<version>@<level>@planner`, so when the planner and the prober both report one defect, both reports stand and merge as two lenses' reports do. The prober's report used to replace the planner's. [The decision](../decisions-archive/2026-12-05-a-probing-planner-reports-under-its-own-source.md) quotes the maintainer's three rulings of 2026-12-05 on the issue.

The readers came first, each from a failing test that planted a planner-keyed sighting in the findings document, so no commit left a reader that ignored a source something wrote:

- `3fbe0066c`: the review's selection counts a finding the planner alone reported.
- `12bf1523c`: the planner and the prober share one findings budget, counted by ID inside `report_finding`'s commit.
- `ba6e76b80` and `7e21310bc`: verification finds the run of a planner's claim. The first form looked a run up by parsing its source and refused test versions that are not hashes; the second matches the claim against each run's `lensSources`.
- `d065725d2`: the notes on findings that rest on no probe, and on a budget's end, read the planner's findings.
- `42ae644fe`: `--rerun` clears the planner's sightings too.
- `f775def9f`: a probe attaches only to the prober's claim. `claimProbes` already matched the run's own source; the test holds it.
- `0cfaa9843`: a lens's shared record carries the planner's sightings, so a recorded round reads the host's verdict.
- `98e3bf2d7`: a finding a probing quick run carried counts under the source that reported it, where the run it escalated to kept it.
- `3f80d4265`: at equal severity the prober speaks. `adjudicate` already ordered tied sightings so, since `<version>@<level>` sorts before its `@planner` form; the test and a comment hold it.

Then `9818238fe` switched `report_finding` to the planner's source. Six ranking tests failed on the commit before it and passed after, rewritten to assert both reports stand. A test at the shared budget and one past it held. `42e7a4cfe` fixed a recorded-round helper that added the planner's producer a second time, now that `3fbe0066c` lists it.

`b3819bb63` deleted the ranking the switch left dead: the kept-or-replaced rule, its `spend.found` writes and reply lines, and `addProof`. An escalation now reads the prober's restatements from the run's own source. `spend.found` stays in `LensDocument`'s shape, optional and unread, so no stored version changed.

`609d10bf8` made `lensSource` private, so the compiler refuses a reader that names one source alone. The plan proposed a text guardrail with a list of allowed callers; the compiler needs no list. A test holds `lensSources` to the shapes core's `lensVersionParts` reads back.

`2be9bc7c1` adds the coordinator's case: two findings in one probing level, the first corrected after the second is reported, keep their own claims and probes.

The plan's commit for the scoped lens variant's live lookup was dropped: `configsFor` already listed the planner's source since #714.

## Mutants

[The inventory](2026-12-06-issue-713-planner-reports-under-its-own-source-mutants.json) lists every mutant of `6ae4a45a4...HEAD` and claims each of the 120 generated mutants in the four files that guard trust or durability: `packages/core/src/record-payloads.ts`, `packages/pipeline/src/findings.ts`, `packages/pipeline/src/lens-tools.ts` and `packages/pipeline/src/review.ts`. Five more are ignored by the mutation configuration.

A scratch runner ran each mutant by hand at `2be9ee84c`, whose source matches `2be9bc7c1`. It named a killing test from the files that reach the mutated code. It then ran that test alone, by its anchored name: exactly one test collected, passing unmutated and failing mutated. 102 mutants fell to those files. The other 18 ran against their package's whole suite, to find a killer:

- 10 fell to existing tests elsewhere: the core record checks, `review.test.ts`, `review-crash.test.ts` and `triage.test.ts`.
- 4 needed new tests, added in `6afa3bf2c`. Three in `sightedBy` fall to its new tests in `sighting-count.test.ts`: reading one finding as the stricter of a run's two reports, whichever source made it. The fourth always named an escalated quick run's sources as producers. It falls to a recorded-round test: the account names the quick run only when the next level kept one of its findings. Each was proved alone, as above.
- 4 are equivalent: the `findings === undefined` guards at `review.ts:1014` and `review.ts:3568`, each with its two mutants. The commit that starts every review writes the findings document (`recordRevision`, `review.ts:2132`) before any lens runs, so neither read finds it absent. Mutant 123 never ran against the suite: the run reached its time limit first, and its guard is 121's.

Result: 116 killed by a named test, 4 equivalent, none unproven.
