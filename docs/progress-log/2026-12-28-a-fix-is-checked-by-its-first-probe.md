# The probe that found a problem is evidence of its fix

For [issue #922](https://github.com/melian-agent/melian/issues/922), by [the decision](../decisions/2026-12-28-a-fix-is-checked-by-the-probe-that-found-the-problem.md).

- A lens record keeps every probe that proved a finding, and `src/kept-probes.ts` runs them again in a later review.
- The verifier is shown what they do now. The coverage reader counts a proof as an earlier answer that the problem was there, and no longer treats a proved finding apart.
- `kept-probes.test.ts` takes a finding from its report to a green review, and holds each way it must stay open.

The first form made each script a gate: one that failed kept the finding from the verifier. The maintainer ruled that a verifier may approve a fix with or without the proof, and the gate went.

Before and after, for `load("../secret")`. The author's fix answers "refused" where the old script expects an error, so the script still fails. Before, only a person could close that finding. Now the verifier says why the failure is harmless, the lens reads the file again, and it closes. `melian coverage` says that its probe did not pass there.

A fresh reviewer tried to break each form before it was built. It found that a finding two attacks proved would close once the first was fixed, since only the first script was kept. Every script is kept now. It also found that a change could keep its own failing script from running, which now counts as not passing.

This also holds the four small edits [the review of record of pull request #972](https://github.com/melian-agent/melian/pull/972#issuecomment-8145091357) left:

- R1: the decision here amends the 2026-12-19 decision for a claim's `checks`.
- R2: two sentences of plan step 24 say that the first design's format is gone.
- R3: `sightingsOf` in core loses a parameter nothing passes, and a comment in the coverage reader gets its "or" back.
