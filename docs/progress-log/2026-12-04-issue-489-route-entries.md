# Issue 489: resolve each route entry's level once

Builder agent: the third Melian round on [pull request #536](https://github.com/melian-agent/melian/pull/536), Codex's adversarial review and the review of record found the level a model runs at worked out in several places. The coordinator raised it as a class. This pass gives a route one resolution, `routeEntries` in `packages/core/src/models.ts`, which both the plan and the run read. Each fix began with a test that failed on the head before it for the reported reason.

- `fd1cb4120`: a route resolves once into ordered `{ model, thinking }` entries. It fixes four findings. `1dde2055`, and both of Codex's: a route that names only `accept` lost its fallbacks' levels without a plan, because the run read the accept names and never the entries. `770105b0`: a lens moved from heavy to light answered on light's fallback `faux/a` at high, heavy commits `faux/a` at low, and the lineage recorded no change of level. Before the fix, three core tests and one pipeline test failed: the bare route kept no level for `faux/second` and none for `faux/third`; a guarded tier refused a fallback at its committed level; the moved lens's lineage was `undefined`; and the accept-only route asked `spare` at low, not high.
- `3e4344c83`: a route that names one model twice, as its model and a fallback or as two fallbacks, now fails to load, by the maintainer's ruling "a" of 2026-12-04 in this session's lane. It answers `ad56085c`: two entries for one model could not hold different levels, and the request key had no level. That was the identity guideline's first failure, an input missing from the key. With one entry per model, the model names its entry, so the key needs no level. Before the fix, five tests failed because the configuration loaded. Rule 9 of [the decision](../decisions-archive/2026-11-16-fallback-own-thinking.md) records it.
- `66cd733b6`: the review of record's R1. A verifier that no model answered recorded `answeredAt: "medium"` from its first candidate's fallback. It now records no level. Before the fix, the stored record contained `"answeredAt":"medium"`.
- `92e7a595e`: the review of record's R2. `MELIAN_EVAL_FALLBACK` split each entry on its first `@`, so `cloudflare-workers-ai/@cf/meta/llama-3.3-70b-instruct-fp8-fast` was refused. It now splits on the last `@`, and only a level Pi knows counts as one. Before the fix, the new test failed.
- `d671e0947`: `491f707b`. The test of an unknown fallback level passed for the wrong reason: its route named no level, so the route-level rule refused it whatever the schema said. Its route now names one, and it expects the schema's own path. With the schema's level replaced by any string, the old test still passed and the new one fails.
- `483bac5b1` and `8e193bfd5`: tests for the mutants the pass's own tests left alive.

The plan keeps its own `runsAt` lookup by model name rather than reading `routeEntries` by position. It chooses and reorders models by name, after credentials and `accept`, so a position in the written route does not name the model at that position in the plan. Both read the same entries, and the duplicate refusal makes a name name one entry.

## Mutants

`melian mutants list 93662f08c...d671e0947 --json --all` listed 196 mutants: config 34, models 38, plan 89, review 9 and the live eval's fallback parser 26. The eval parser guards neither trust nor durability, so it owes no proof. [The inventory](2026-12-04-issue-489-route-entries-mutants.json) carries each claim. Its `claimsIn` was added by hand, naming the four files that owe one; the source did not change after `d671e0947`.

Each claimed mutant ran by hand against its named test alone, at `8e193bfd5`: one test collected, passing unmutated, then failing mutated. All 160 claimed kills held: config 32, models 36, plan 83 and review 9. Nine of them needed the tests in `483bac5b1` and `8e193bfd5`, and three fell to existing tests in `packages/core/test/thinking-plan.test.ts` outside the files the first run searched. Ten mutants are equivalent.

Equivalent, with reasons:

- `config.ts` 1185:36 and 1186:27, `["Stryker was here"]` for an empty list: a list of one name cannot name it twice.
- `models.ts` 100:26, `route.model` for `route?.model`: with no route the names are empty, so the callback never runs.
- `models.ts` 102:9, the condition forced false: an entry then carries `thinking: undefined`, and every reader, `resolveModelRoute` and the plan's `.thinking` reads, checks for `undefined` again.
- `plan.ts` 322:22, the condition forced false: loading refuses fallbacks with no model and no `accept`, and this branch runs only when `accept` is absent.
- `plan.ts` 446:26, forced true, forced false and `!==`: `runsAt` does not depend on order, and `accepted()` keeps the same set either way.
- `plan.ts` 572:65, `["Stryker was here"]`: a sentinel no model is named.
- `plan.ts` 762:7, `lineage.thinking` for `lineage?.thinking`: the branch runs only when the check is outside a guarded route and the first wording did not apply. A model outside `accept` always records a lineage, and a relevelled model with none takes the first wording, so `lineage` is defined there.
