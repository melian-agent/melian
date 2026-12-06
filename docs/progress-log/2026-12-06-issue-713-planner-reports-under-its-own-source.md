# Issue 713, second pull request: a probing planner reports under its own source

Builder agent: the second of [issue #713](https://github.com/melian-agent/melian/issues/713)'s two pull requests, after [pull request #714](https://github.com/melian-agent/melian/pull/714). A probing run's planner now reports under `<version>@<level>@planner`, so when the planner and the prober both report one defect, both reports stand and merge as two lenses' reports do. The prober's report used to replace the planner's. [The decision](../decisions/2026-12-05-a-probing-planner-reports-under-its-own-source.md) quotes the maintainer's three rulings of 2026-12-05 on the issue.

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
