# The verifier takes its route's first model

[Issue #766](https://github.com/melian-agent/melian/issues/766). The maintainer said "drop the family preference" on 2026-12-12, in the coordinator's session, and [the decision](../decisions-archive/2026-12-12-verifier-is-its-routes-first-model.md) records the rule.

- `verifierRoute` in `packages/core/src/plan.ts` keeps the route's own order: its entries, then `accept`, credentialed only. The finder's own model moves last and is never removed.
- A planned model stores its catalogue `name`, and the plan tells the finder's own model with `sameModel` over it, so the same model under Bedrock's or OpenRouter's provider counts. A plan stored before names tells only the same reference. The family is no longer derived; an older plan's `family` still loads.
- The family notices became own-model notices, in doctor and in the review's `Plan:` lines. A failover notice names every model that must fail before the finder's own, the finder's primary included, once each. Nothing blocks on them.
- Doctor no longer prints a family beside the verifier.
- The verification candidate's key holds the finder and the route, so each stored verification is asked again once. The identity guideline's row says so.
- `npm run code-hashes` recorded the new hashes.

## Tests first

Four tests in `packages/core/test/plan.test.ts`, under "the verifier's route order", failed on the old code and pass on the new: a one-model route that is the finder's own still verifies, with its notice; a Bedrock or OpenRouter name for the finder's model counts as its own; a failover that ends on the finder's own model is noted; each candidate keeps its own thinking level once the finder's model moves last. Each fails with its guard removed by hand. A fifth test, for a stored plan where only the finder's model kept its name, kills the one mutant the first four left.

## Mutation proof

`plan.ts` guards trust: it decides which model judges what blocks. The inventory is [2026-12-12-issue-766-verifier-route-order-mutants.json](2026-12-12-issue-766-verifier-route-order-mutants.json), over `origin/main...d914f1ea4`, with claims in `plan.ts` only. Of its 60 rows in that file, 49 are generated and 11 are ignored string literals. Every one of the 49 was run by hand at d914f1ea4: the named test, alone, passed unmutated and failed mutated. 37 are claimed `new-test`, on tests this change added, and 12 `killed`, on existing tests. None is equivalent and none is a suite claim. The one row in `code-hashes.ts` owes no claim.
