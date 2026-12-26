# A basis's policy commit must be on the base's history

For [issue #877](https://github.com/melian-agent/melian/issues/877), after [the first entry](2026-12-21-issue-877-basis-reader.md).

The maintainer ruled on 2026-12-24, "877 basis policy on base history", and the coordinator [recorded it on the issue](https://github.com/melian-agent/melian/issues/877#issuecomment-8041209367). `RecordedRound.read` now reads a round not reviewed when the policy commit its basis names is not on the base's history: the base branch's tip for a pull request, and a range's base. `melian findings` asks git's `merge-base --is-ancestor`, and a commit git cannot place reads as off the history. [The decision](../decisions-archive/2026-12-24-a-basis-policy-is-on-the-base-history.md) records the rule against the owed-only round decision.

## Tests first

`findings-basis.test.ts` builds a branch commit whose `melian.yaml` drops the correctness lens, and a round whose basis names it. On e8dcbbfab, without the rule, that round passed: `expected [ 'passed', undefined ]` where the test wants it not reviewed. With the rule it reads not reviewed. The unit test of the refusal's message failed the same way on e8dcbbfab and passes now. A second CLI test names an older commit of the base branch and passes before and after: it fails a rule that accepts only the base's tip.

## The same pass

`carriedFrom` now leans on `mergeSightings`, which keeps the last sighting and claim of each producer, so the reader lists carried ones before the round's own and drops its own filters. New tests cover a refuted carried finding, several carried findings, a static check's sighting, the reader's refusals at the store, and which dismissals a verdict names.
