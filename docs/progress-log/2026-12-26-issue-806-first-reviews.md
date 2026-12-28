# Issue 806: the first reviews of the pooled status

The first fix pass of [pull request #944](https://github.com/melian-agent/melian/pull/944), after [Melian's own full review](https://github.com/melian-agent/melian/pull/944#issuecomment-8092839274) and [the review of record](https://github.com/melian-agent/melian/pull/944#issuecomment-8092843052), which would have blocked it. [What each finding was](https://github.com/melian-agent/melian/pull/944#issuecomment-8092861034), and what came of it, is on the pull request.

## Two rules changed

- **No review decides past a lost record or several merge bases.** The first form excused a full review from a lost record. The review of record found the excuse too wide, and that several merge bases could never pass. One rule was written for both, and [82 tests attacked it](https://github.com/melian-agent/melian/pull/944#issuecomment-8094133879) on a prototype. They found four ways to a green status that should not be. Neither case had ever happened, so the excuse went, and the status names the way out.
- **The status follows the base's policy as it is now.** A review made under an older policy could turn it green after `main` had tightened. `melian findings` still reads one round by its own. The maintainer ruled "944 current rules" on 27 December 2026, his time.

He also ruled ["806 no extra reviews"](https://github.com/melian-agent/melian/issues/806#issuecomment-8098081717) that day. So no full review runs beside the first pull requests on the new way. For the first three, the builder compares the files each review read with what git says changed. One mismatch brings the full reviews back.

## What else was wrong

- `melian dismiss` said a status it had not set. Both reviews found it.
- The comment said earlier reviews covered files nobody had read.
- A rerun whose records were lost could write `error` over a newer status.
- The status step never checked that it read the round just relayed.
- A policy change between two writers went unseen, since only the number of records was compared.
- The status counted what to acknowledge in one round alone. Another builder found it while reading.
- A policy that did not load left the old status standing.

Each fix began with a test that failed for the reported reason. The first test for the policy change passed on the old code: its new policy also hid the records, which the old check did see. It was written again.

## Left as it is

A guardrail or static check counts under the rules it ran under, since no record says which those were. It was so before, and the decision says it.

## Mutants

[The inventory](2026-12-26-issue-806-first-reviews-mutants.json) covers the pass's own commits, `a159b02a3...fa8c240b6`: 175 mutants, 174 killed and 1 equivalent. Each kill ran alone against its named test, and all 42 named tests pass unmutated. A first run left 17 of 164 alive. Most fell with code that was not needed. One showed that a round refused for another reason could have been told a record was lost.
