# A fix is checked by the probe that found the problem

For [issue #922](https://github.com/melian-agent/melian/issues/922), by [the decision](../decisions/2026-12-28-a-fix-is-checked-by-the-probe-that-found-the-problem.md).

- A lens record keeps every probe that proved a finding, and `src/kept-probes.ts` runs them again in a later review.
- The coverage reader closes a probing report on a claim that names it in `reran`.
- `kept-probes.test.ts` takes a finding from its report to a green review, and holds each way it must stay open.

A fresh reviewer tried to break the rule before it was built. It found that a finding two attacks proved would close once the first was fixed, since only the first script was kept. Every script is kept now.

This also holds the four small edits [the review of record of pull request #972](https://github.com/melian-agent/melian/pull/972#issuecomment-8145091357) left:

- R1: the decision here amends the 2026-12-19 decision for a claim's `checks`.
- R2: two sentences of plan step 24 say that the first design's format is gone.
- R3: `sightingsOf` in core loses a parameter nothing passes, and a comment in the coverage reader gets its "or" back.
